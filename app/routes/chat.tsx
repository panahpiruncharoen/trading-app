import type { Route } from "./+types/chat";
import { NavLink, useFetcher, useSearchParams } from "react-router";
import { redirect } from "react-router";
import { useContext, useEffect, useRef, useState } from "react";
import { UserContext } from "~/lib/context"
import { getChatId, groupBySender, previewOf, sendMessage, type Message } from "~/lib/chat"
import { compressMedia, mediaProblem, mediaTypeOf } from "~/lib/media"
import { auth, db, storage } from "~/lib/firebase"
import { getDownloadURL, ref } from "firebase/storage"
import { Paperclip, X } from "lucide-react"
import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  query,
  where,
} from "firebase/firestore";
import { LogoutButton } from "~/components/logout-button"
import { DonationDialog, DonationList } from "~/components/donations"
import { Bubble, BubbleContent, BubbleGroup } from "~/components/ui/bubble"
import { Button } from "~/components/ui/button"
import { Input } from "~/components/ui/input"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "~/components/ui/card"

async function getUsername(uid: string) {
  const user = await getDoc(doc(db, "users", uid))
  return `${user.data()?.firstName ?? ""} ${user.data()?.lastName ?? ""}`.trim() || "Unknown user"
}

export async function clientLoader({ params }: Route.ClientLoaderArgs) {
  await auth.authStateReady()
  const user = auth.currentUser
  if(!user) {
    return redirect("/login")
  }
  if (params.uid === user.uid) {
    return redirect("/chat")
  }
  return {
    partnerUid: params.uid ?? null,
    partnerName: params.uid ? await getUsername(params.uid) : null,
  }
}

export async function clientAction({
  request,
  params,
}: Route.ClientActionArgs) {
  await auth.authStateReady()
  const user = auth.currentUser
  if (!user) {
    return redirect("/login")
  }
  const formData = await request.formData();
  const content = String(formData.get("content") ?? "").trim();
  const media = formData.get("media")
  const file = media instanceof File && media.size > 0 ? media : null
  if (!params.uid || (!content && !file)) {
    return { error: null }
  }
  const problem = file && mediaProblem(file)
  if (problem) {
    return { error: problem }
  }
  try {
    await sendMessage(db, user.uid, params.uid, content, file ? { storage, file } : undefined)
  } catch (error) {
    console.error(error)
    return { error: "Message not sent. You may be sending messages too quickly, have sent too many photos and videos today, or this user isn't accepting messages from you" }
  }
  return { error: null }
}

export function meta({}: Route.MetaArgs) {
  return [
    { title: "New React Router App" },
    { name: "description", content: "Welcome to React Router!" },
  ];
}

// all messages the current user has sent or received, kept up to date
function useMessages(uid: string | undefined) {
  const [messages, setMessages] = useState<Message[]>([])
  useEffect(() => {
    if (!uid) return
    // two separate queries instead of or(), so each one matches the security rules exactly
    const sent = new Map<string, Message>()
    const received = new Map<string, Message>()
    function listen(field: "from" | "to", into: Map<string, Message>) {
      const q = query(collection(db, "chats"), where(field, "==", uid))
      return onSnapshot(q, (snapshot) => {
        into.clear()
        for (const message of snapshot.docs) {
          // estimate so our own message shows up before the server sets the timestamp
          const data = message.data({ serverTimestamps: "estimate" })
          into.set(message.id, {
            id: message.id,
            chatId: data.chatId,
            content: data.content,
            from: data.from,
            to: data.to,
            timestamp: data.timestamp?.toDate() ?? new Date(),
            ...(data.mediaPath && { media: { path: data.mediaPath, type: data.mediaType } }),
          })
        }
        const messages = [...new Map([...sent, ...received]).values()]
        messages.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime())
        setMessages(messages)
      }, (error) => console.error(`chats where ${field} == uid:`, error))
    }
    const unsubscribeSent = listen("from", sent)
    const unsubscribeReceived = listen("to", received)
    return () => {
      unsubscribeSent()
      unsubscribeReceived()
    }
  }, [uid])
  return messages
}

function formatTime(date: Date) {
  return date.toLocaleString("en-GB", { dateStyle: "short", timeStyle: "short" })
}

function Conversations({uid, messages, partnerUid}: {uid: string, messages: Message[], partnerUid: string | null}) {
  const [names, setNames] = useState<Record<string, string>>({})
  // latest message per conversation, newest conversation first
  const latest = new Map<string, Message>()
  for (const message of messages) {
    latest.delete(message.chatId)
    latest.set(message.chatId, message)
  }
  const conversations = [...latest.values()].reverse().map((message) => ({
    partner: message.from === uid ? message.to : message.from,
    message,
  }))
  const partners = conversations.map((conversation) => conversation.partner).join(",")

  useEffect(() => {
    const missing = partners.split(",").filter((partner) => partner && !(partner in names))
    if (missing.length === 0) return
    Promise.all(missing.map(async (partner) => [partner, await getUsername(partner)] as const))
      .then((entries) => setNames((names) => ({...names, ...Object.fromEntries(entries)})))
  }, [partners])

  return (
    <Card className="w-1/4">
      <CardHeader>
        <CardTitle>Chats</CardTitle>
        <CardDescription>Your conversations</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-1">
        {conversations.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No chats yet. Open someone's profile and press Chat to start one.
          </p>
        )}
        {conversations.map(({partner, message}) => (
          <NavLink
            key={partner}
            to={`/chat/${partner}`}
            className={`rounded-lg p-2 hover:bg-muted ${partner === partnerUid ? "bg-muted" : ""}`}
          >
            <p className="font-semibold">{names[partner] ?? "..."}</p>
            <p className="text-sm text-muted-foreground truncate">
              {message.from === uid ? "You: " : ""}{previewOf(message)}
            </p>
          </NavLink>
        ))}
      </CardContent>
    </Card>
  )
}

// download urls don't change, so each one is only looked up once per visit
const mediaUrls = new Map<string, Promise<string>>()

function useMediaUrl(path: string) {
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let current = true
    if (!mediaUrls.has(path)) mediaUrls.set(path, getDownloadURL(ref(storage, path)))
    mediaUrls.get(path)!.then(
      (url) => current && setUrl(url),
      (error) => {
        console.error(error)
        // let a later visit try again
        mediaUrls.delete(path)
        if (current) setFailed(true)
      })
    return () => { current = false }
  }, [path])
  return { url, failed }
}

function ChatMedia({ media }: { media: NonNullable<Message["media"]> }) {
  const { url, failed } = useMediaUrl(media.path)
  if (failed) {
    return <p className="text-sm text-muted-foreground italic">This {media.type === "video" ? "video" : "photo"} is no longer available</p>
  }
  if (!url) {
    return <div className="h-48 w-64 animate-pulse rounded-2xl bg-muted" />
  }
  return media.type === "video" ? (
    <video src={url} controls playsInline preload="metadata" className="max-h-72 max-w-full rounded-2xl bg-black" />
  ) : (
    <a href={url} target="_blank" rel="noreferrer">
      <img src={url} alt="Photo sent in chat" className="max-h-72 max-w-full rounded-2xl object-contain" />
    </a>
  )
}

// a photo or video picked for the next message, shrunk before it is sent
type Attachment = { file: File, url: string } | { compressing: number } | null

function useAttachment() {
  const [attachment, setAttachment] = useState<Attachment>(null)
  const [error, setError] = useState<string | null>(null)
  const abort = useRef<AbortController | null>(null)

  // object urls hold the file in memory until revoked
  useEffect(() => {
    if (attachment && "url" in attachment) {
      return () => URL.revokeObjectURL(attachment.url)
    }
  }, [attachment])
  useEffect(() => () => abort.current?.abort(), [])

  async function pick(file: File) {
    abort.current?.abort()
    const controller = new AbortController()
    abort.current = controller
    setError(null)
    setAttachment({ compressing: 0 })
    try {
      const compressed = await compressMedia(file, (done) => {
        if (!controller.signal.aborted) setAttachment({ compressing: done })
      }, controller.signal)
      if (!controller.signal.aborted) setAttachment({ file: compressed, url: URL.createObjectURL(compressed) })
    } catch (error) {
      if (controller.signal.aborted) return
      setAttachment(null)
      setError(error instanceof Error ? error.message : "This file can't be sent")
    }
  }

  function clear() {
    abort.current?.abort()
    abort.current = null
    setAttachment(null)
    setError(null)
  }

  return { attachment, error, pick, clear }
}

function AttachmentPreview({ attachment, onRemove }: { attachment: NonNullable<Attachment>, onRemove: () => void }) {
  return (
    <div className="flex w-full items-center gap-2">
      {"compressing" in attachment ? (
        <p className="text-sm text-muted-foreground">Compressing... {Math.round(attachment.compressing * 100)}%. Keep this tab open</p>
      ) : mediaTypeOf(attachment.file.type) === "video" ? (
        <video src={attachment.url} muted playsInline className="h-20 rounded-lg bg-black" />
      ) : (
        <img src={attachment.url} alt="Photo to send" className="h-20 rounded-lg object-cover" />
      )}
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove attachment" onClick={onRemove}>
        <X />
      </Button>
    </div>
  )
}

type ConversationProps = {
  uid: string,
  partnerUid: string,
  partnerName: string,
  messages: Message[],
  onOpenDonation: (id: string) => void,
}

function Conversation({uid, partnerUid, partnerName, messages, onOpenDonation}: ConversationProps) {
  const fetcher = useFetcher<typeof clientAction>()
  const formRef = useRef<HTMLFormElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const { attachment, error: attachmentError, pick, clear } = useAttachment()
  const ready = attachment && "file" in attachment ? attachment : null
  const bottomRef = useRef<HTMLDivElement>(null)
  const chatId = getChatId(uid, partnerUid)
  const conversation = messages.filter((message) => message.chatId === chatId)

  // clear the input once a message has been sent
  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data && !fetcher.data.error) {
      formRef.current?.reset()
      clear()
    }
  }, [fetcher.state, fetcher.data])

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const formData = new FormData(event.currentTarget)
    if (ready) formData.set("media", ready.file)
    fetcher.submit(formData, { method: "post", encType: "multipart/form-data" })
  }

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" })
  }, [conversation.length])

  return (
    <Card className="w-1/2">
      <CardHeader>
        <CardTitle>
          <NavLink to={`/profile/${partnerUid}`} className="hover:underline">{partnerName}</NavLink>
        </CardTitle>
        <DonationList uid={uid} partnerUid={partnerUid} onOpen={onOpenDonation} />
      </CardHeader>
      <CardContent className="flex flex-col gap-4 h-[60vh] overflow-y-auto">
        {conversation.length === 0 && (
          <p className="text-sm text-muted-foreground">No messages yet. Say hello!</p>
        )}
        {groupBySender(conversation).map((group) => {
          const isMine = group[0].from === uid
          const align = isMine ? "end" : "start"
          return (
            <BubbleGroup key={group[0].id}>
              {group.map((message) => (
                <Bubble key={message.id} align={align} variant={isMine ? "default" : "secondary"}>
                  {message.media && <ChatMedia media={message.media} />}
                  {message.content && <BubbleContent className="whitespace-pre-wrap">{message.content}</BubbleContent>}
                </Bubble>
              ))}
              <p className={`text-xs text-muted-foreground ${isMine ? "self-end" : ""}`}>
                {formatTime(group.at(-1)!.timestamp)}
              </p>
            </BubbleGroup>
          )
        })}
        <div ref={bottomRef} />
      </CardContent>
      <CardFooter className="flex-col gap-2">
        {attachment && <AttachmentPreview attachment={attachment} onRemove={clear} />}
        <fetcher.Form method="post" ref={formRef} onSubmit={onSubmit} className="flex w-full gap-2">
          <Input type="text" name="content" placeholder="Type a message..." autoComplete="off" required={!ready} />
          {/* no name, so the original file is never sent; the compressed one is added in onSubmit */}
          <input
            ref={fileInput}
            type="file"
            accept="image/*,video/*"
            aria-label="Photo or video"
            className="hidden"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              // cleared so picking the same file again still fires onChange
              event.currentTarget.value = ""
              if (file) pick(file)
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Attach a photo or video"
            disabled={fetcher.state !== "idle"}
            onClick={() => fileInput.current?.click()}
          >
            <Paperclip />
          </Button>
          <Button type="submit" disabled={fetcher.state !== "idle" || (!!attachment && !ready)}>Send</Button>
        </fetcher.Form>
        {attachmentError ?? fetcher.data?.error}
      </CardFooter>
    </Card>
  )
}

export default function Chat({ loaderData }: Route.ComponentProps) {
  const { user } = useContext(UserContext)
  const messages = useMessages(user?.uid)
  const { partnerUid, partnerName } = loaderData
  // set when a gift was just offered, or a donation was picked from the list
  const [searchParams, setSearchParams] = useSearchParams()
  const donationId = searchParams.get("donation")
  function openDonation(id: string | null) {
    setSearchParams(id ? { donation: id } : {}, { replace: true })
  }
  return <>
    <div id="top-bar" className="flex gap-5 me-5 mt-3 justify-end">
      <NavLink to="/">home</NavLink>
      <NavLink to="/exchanges">exchanges</NavLink>
      <NavLink to="/chat" className="text-red-500">chat</NavLink>
      <NavLink to="/history">history</NavLink>
      <NavLink to="/profile">profile</NavLink>
      <NavLink to="/settings">settings</NavLink>
      <LogoutButton />
    </div>
    {user && (
      <div className="w-full flex justify-center gap-4 mt-10">
        <Conversations uid={user.uid} messages={messages} partnerUid={partnerUid} />
        {partnerUid && partnerName ? (
          <Conversation uid={user.uid} partnerUid={partnerUid} partnerName={partnerName} messages={messages} onOpenDonation={openDonation} />
        ) : (
          <Card className="w-1/2">
            <CardContent>
              <p className="text-muted-foreground">Select a chat to start messaging.</p>
            </CardContent>
          </Card>
        )}
      </div>
    )}
    <DonationDialog donationId={donationId} onOpenChange={(open) => !open && openDonation(null)} />
  </>
}
