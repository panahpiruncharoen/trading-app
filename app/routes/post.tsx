import type { Route } from "./+types/post";
import { NavLink } from "react-router";
import { redirect, Form, useNavigation, useSubmit } from "react-router";
import { useEffect, useRef, useState } from "react";
import { auth, db, storage } from "~/lib/firebase"
import { collection, doc, getDoc, runTransaction, serverTimestamp, setDoc } from "firebase/firestore";
import { deleteObject, ref, uploadBytes } from "firebase/storage";
import { LogoutButton } from "~/components/logout-button"
import { Button } from "~/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "~/components/ui/card"
import { Input } from "~/components/ui/input"
import { Label } from "~/components/ui/label"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select"
import { getPostType, PostTypeList } from "~/lib/post-types"
import { compressVideo, mediaTypeOf } from "~/lib/media"
import { getPosition, toPostLocation, type Coordinates } from "~/lib/location"
import { countUploads, MAX_UPLOADS } from "~/lib/upload-limit"

// photos and videos share the same 5 slots
// keep in sync with storage.rules and firestore.rules
const MAX_FILES = 5
const MAX_IMAGE_SIZE = 5 * 1024 * 1024
// videos are compressed in the browser first, see compressVideo in app/lib/media.ts
const MAX_VIDEO_SIZE = 20 * 1024 * 1024
// how long posting waits for a location that is still being found, before going on without it
const LOCATION_WAIT = 5_000
const TOO_MANY = `You can attach at most ${MAX_FILES} photos and videos`

function fileProblem(file: File) {
  const type = mediaTypeOf(file.type)
  if (type === "image" && file.size < MAX_IMAGE_SIZE) return null
  if (type === "video" && file.size < MAX_VIDEO_SIZE) return null
  return "Photos must be under 5 MB and videos under 20 MB"
}

// storage.rules only accepts a post's files once they are reserved here, which is refused after too many in a day
function reserveUploads(uid: string, postId: string, files: number) {
  const reservation = doc(db, "postUploads", uid)
  return runTransaction(db, async (transaction) => {
    const last = (await transaction.get(reservation)).data()
    // trying the same post again doesn't count its files twice
    if (last?.postId === postId && last.files >= files) return
    transaction.set(reservation, { postId, files, ...countUploads(last, files) })
  })
}

export async function clientLoader() {
  await auth.authStateReady()
  const user = auth.currentUser
  if(!user) {
    return redirect("/login")
  }
}

export async function clientAction({
  request,
}: Route.ClientActionArgs) {
  await auth.authStateReady()
  const user = auth.currentUser
  if (!user) {
    return redirect("/login")
  }
  const formData = await request.formData();
  const title = String(formData.get("title") ?? "").trim();
  const content = String(formData.get("content") ?? "").trim();
  const type = getPostType(formData.get("type"))?.value;
  if (!title || !content || !type) {
    return "Please fill in all fields"
  }
  // an empty file input still sends one nameless file
  const files = formData.getAll("media").filter((file): file is File => file instanceof File && file.size > 0)
  if (files.length > MAX_FILES) {
    return TOO_MANY
  }
  const problem = files.map(fileProblem).find(Boolean)
  if (problem) {
    return problem
  }
  // the id is picked once per form, so a request sent twice targets the same post
  const postId = String(formData.get("postId") ?? "")
  if (!postId || postId.includes("/")) {
    return "Could not create your post, please try again"
  }
  // missing when the author didn't share it; the post is then left out of Near Me
  const location = formData.has("lat") && formData.has("lng")
    ? toPostLocation({ lat: Number(formData.get("lat")), lng: Number(formData.get("lng")) })
    : null
  const post = doc(db, "posts", postId)
  // files are named by index, so storage.rules can cap a post at 5; videos live in the same slots,
  // and mediaTypes says which slot holds which
  const mediaPaths = files.map((_, i) => `posts/${user.uid}/${post.id}/${i}`)
  const mediaTypes = files.map((file) => mediaTypeOf(file.type)!)
  // a post that already exists means this request was a repeat of one that succeeded
  async function alreadyPosted() {
    const existing = await getDoc(post).catch(() => null)
    return existing?.exists() && existing.data().uid === user!.uid
  }
  if (await alreadyPosted()) {
    return redirect("/profile")
  }
  if (files.length > 0) {
    try {
      await reserveUploads(user.uid, post.id, files.length)
    } catch (error) {
      console.error(error)
      return `Could not upload your photos and videos. You may have reached the limit of ${MAX_UPLOADS} a day, so try again later or post without them`
    }
  }
  // the rules only allow creating files and posts, never overwriting them, so a repeat can't make a second copy
  const uploads = await Promise.allSettled(files.map((file, i) => uploadBytes(ref(storage, mediaPaths[i]), file, { contentType: file.type })))
  try {
    const failed = uploads.find((upload) => upload.status === "rejected")
    if (failed) {
      throw failed.reason
    }
    await setDoc(post, {
      uid: user.uid,
      type,
      title,
      content,
      mediaPaths,
      mediaTypes,
      timestamp: serverTimestamp(),
      ...(location && { location }),
    })
  } catch (error) {
    console.error(error)
    if (await alreadyPosted()) {
      return redirect("/profile")
    }
    // don't leave files behind for a post that was never made, but only ones this request uploaded,
    // as the others may belong to a repeat of this request that is still running
    await Promise.allSettled(mediaPaths
      .filter((_, i) => uploads[i].status === "fulfilled")
      .map((path) => deleteObject(ref(storage, path))))
    return "Could not create your post, please try again"
  }
  // your own posts are shown on your profile, not the home page
  return redirect("/profile");
}

export function meta({}: Route.MetaArgs) {
  return [
    { title: "New React Router App" },
    { name: "description", content: "Welcome to React Router!" },
  ];
}

// a photo or video picked for the post; videos are compressed first, which takes as long as the video lasts
type Attachment = { key: number, file: File, url: string } | { key: number, compressing: number }

function useAttachments() {
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [error, setError] = useState<string | null>(null)
  const nextKey = useRef(0)
  const aborts = useRef(new Map<number, AbortController>())
  const current = useRef(attachments)
  current.current = attachments
  // object urls hold the file in memory until revoked
  useEffect(() => () => {
    aborts.current.forEach((controller) => controller.abort())
    current.current.forEach((attachment) => "url" in attachment && URL.revokeObjectURL(attachment.url))
  }, [])

  function replace(key: number, next: Attachment | null) {
    setAttachments((list) => next ? list.map((item) => item.key === key ? next : item) : list.filter((item) => item.key !== key))
  }

  async function compress(key: number, file: File) {
    const controller = new AbortController()
    aborts.current.set(key, controller)
    try {
      const compressed = await compressVideo(file, (done) => {
        if (!controller.signal.aborted) replace(key, { key, compressing: done })
      }, controller.signal)
      if (controller.signal.aborted) return
      if (fileProblem(compressed)) throw new Error("This video is too large. Try a shorter one")
      replace(key, { key, file: compressed, url: URL.createObjectURL(compressed) })
    } catch (error) {
      if (controller.signal.aborted) return
      replace(key, null)
      setError(error instanceof Error ? error.message : "This video can't be attached")
    } finally {
      aborts.current.delete(key)
    }
  }

  function add(picked: File[]) {
    setError(null)
    const room = MAX_FILES - attachments.length
    if (picked.length > room) setError(TOO_MANY)
    const added: Attachment[] = []
    for (const file of picked.slice(0, Math.max(0, room))) {
      const key = nextKey.current++
      const type = mediaTypeOf(file.type)
      if (type === "video") {
        added.push({ key, compressing: 0 })
        compress(key, file)
      } else if (type === "image" && !fileProblem(file)) {
        added.push({ key, file, url: URL.createObjectURL(file) })
      } else {
        // still added, so the post explains the problem when it is sent
        added.push({ key, file, url: "" })
      }
    }
    setAttachments((list) => [...list, ...added])
  }

  function remove(key: number) {
    aborts.current.get(key)?.abort()
    const attachment = attachments.find((item) => item.key === key)
    if (attachment && "url" in attachment && attachment.url) URL.revokeObjectURL(attachment.url)
    replace(key, null)
    setError(null)
  }

  return { attachments, error, add, remove }
}

function AttachmentPreview({ attachment }: { attachment: Attachment }) {
  if ("compressing" in attachment) {
    return (
      <div className="flex size-20 items-center justify-center rounded-lg border text-center text-xs text-muted-foreground">
        Compressing... {Math.round(attachment.compressing * 100)}%
      </div>
    )
  }
  if (!attachment.url) {
    return <div className="flex size-20 items-center justify-center overflow-hidden rounded-lg border p-1 text-center text-xs break-all">{attachment.file.name}</div>
  }
  return mediaTypeOf(attachment.file.type) === "video"
    ? <video src={attachment.url} muted playsInline aria-label="Video to attach" className="size-20 rounded-lg border bg-black object-cover" />
    : <img src={attachment.url} alt="" className="size-20 rounded-lg border object-cover" />
}

// asks for the author's location as soon as the form opens, so it is usually known before they post
function useLocation() {
  const [status, setStatus] = useState<"locating" | "found" | "missing">("locating")
  const [problem, setProblem] = useState("")
  const position = useRef<Promise<Coordinates | null>>(Promise.resolve(null))

  function locate() {
    setStatus("locating")
    position.current = getPosition().then((coordinates) => {
      setStatus("found")
      return coordinates
    }, (error: Error) => {
      setStatus("missing")
      setProblem(error.message)
      return null
    })
  }
  useEffect(locate, [])

  // null when there is none, or when it takes too long, like when the permission question is left open
  function getLocation() {
    return Promise.race([
      position.current,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), LOCATION_WAIT)),
    ])
  }

  return { status, problem, locate, getLocation }
}

export default function Post({ actionData }: Route.ComponentProps) {
  // stays the same across retries, and a new one comes with the next visit to this page
  const [postId] = useState(() => doc(collection(db, "posts")).id)
  // stays disabled until the action has finished, so the post can't be sent twice
  const [waiting, setWaiting] = useState(false)
  const posting = useNavigation().state !== "idle" || waiting
  const { status: locationStatus, problem: locationProblem, locate, getLocation } = useLocation()
  const submit = useSubmit()
  const { attachments, error: attachmentError, add, remove } = useAttachments()
  const compressing = attachments.some((attachment) => "compressing" in attachment)

  function onFilesChange(event: React.ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    add(Array.from(input.files ?? []))
    // so the same file can be picked again after removing it
    input.value = ""
  }

  // the picked files are sent from state, as videos are swapped for their compressed copies
  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (posting || compressing) return
    const formData = new FormData(event.currentTarget)
    for (const attachment of attachments) {
      if ("file" in attachment) formData.append("media", attachment.file)
    }
    setWaiting(true)
    const location = await getLocation()
    if (location) {
      formData.set("lat", String(location.lat))
      formData.set("lng", String(location.lng))
    }
    // resolves once the action has finished
    await submit(formData, { method: "post", encType: "multipart/form-data" })
    setWaiting(false)
  }

  return <>
    <div id="top-bar" className="flex gap-5 me-5 mt-3 justify-end">
      <NavLink to="/">home</NavLink>
      <NavLink to="/exchanges">exchanges</NavLink>
      <NavLink to="/chat">chat</NavLink>
      <NavLink to="/history">history</NavLink>
      <NavLink to="/profile">profile</NavLink>
      <NavLink to="/settings">settings</NavLink>
      <LogoutButton />
    </div>
    <div className="w-full flex justify-center mt-10">
      <Card className="w-1/2">
        <CardHeader>
          <CardTitle>Create a post</CardTitle>
          <CardDescription>
            Choose what kind of post this is, then add a title and information
          </CardDescription>
        </CardHeader>
        <Form method="post" encType="multipart/form-data" onSubmit={onSubmit}>
          <input type="hidden" name="postId" value={postId} />
          <CardContent>
            <div className="flex flex-col gap-6">
              <div className="grid gap-2">
                <Label htmlFor="type">Type</Label>
                <Select items={PostTypeList} name="type" required>
                  <SelectTrigger id="type" className="w-[180px]">
                    <SelectValue placeholder="Type" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {PostTypeList.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <ul className="text-sm text-muted-foreground">
                  {PostTypeList.map((item) => (
                    <li key={item.value}><span className="font-medium">{item.label}</span>: {item.hint}</li>
                  ))}
                </ul>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="title">Title</Label>
                <Input
                  id="title"
                  type="text"
                  name="title"
                  placeholder="Title"
                  required
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="content">Information</Label>
                <textarea
                  id="content"
                  name="content"
                  rows={5}
                  placeholder="Write your information here..."
                  className="w-full rounded-lg border border-input bg-transparent px-2.5 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                  required
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="media">Photos and videos (up to {MAX_FILES})</Label>
                <Input
                  id="media"
                  type="file"
                  accept="image/*,video/*"
                  multiple
                  disabled={attachments.length >= MAX_FILES}
                  onChange={onFilesChange}
                />
                <p className="text-sm text-muted-foreground">Videos can be up to 1 minute long</p>
                {attachments.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {attachments.map((attachment) => (
                      <div key={attachment.key} className="relative">
                        <AttachmentPreview attachment={attachment} />
                        <button
                          type="button"
                          aria-label="Remove attachment"
                          onClick={() => remove(attachment.key)}
                          className="absolute -top-2 -right-2 size-5 rounded-full bg-black text-xs text-white"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {compressing && <p className="text-sm text-muted-foreground">Keep this tab open while your video is compressing</p>}
                {attachmentError && <p className="text-sm text-destructive">{attachmentError}</p>}
              </div>
              <div className="grid gap-2">
                <p className="text-sm font-medium">Location</p>
                <p className="text-sm text-muted-foreground">
                  {locationStatus === "locating" && "Finding your location. "}
                  {locationStatus === "missing"
                    ? `${locationProblem}. You can still post, but people won't find it with Near Me`
                    : "Your approximate location (to about 1 km) is saved with the post and visible to everyone, so people nearby can find it"}
                </p>
                {locationStatus === "missing" && (
                  <Button type="button" variant="outline" size="sm" className="w-fit" onClick={locate}>Use my location</Button>
                )}
              </div>
            </div>
          </CardContent>
          <CardFooter className="flex-col gap-2 mt-6">
            <Button type="submit" className="w-full" disabled={posting || compressing}>
              {posting ? "Posting..." : compressing ? "Compressing video..." : "Post"}
            </Button>
            {!posting && actionData}
          </CardFooter>
        </Form>
      </Card>
    </div>
  </>
}
