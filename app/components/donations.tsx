import { useContext, useEffect, useState } from "react"
import { useNavigate } from "react-router"
import { doc, getDoc, onSnapshot } from "firebase/firestore"
import { CircleCheckIcon, CircleIcon } from "lucide-react"
import { db } from "~/lib/firebase"
import { UserContext } from "~/lib/context"
import {
  DonationStatusList,
  fromSnapshot,
  getAllowedActions,
  isClosed,
  isVisible,
  closeInactiveOffers,
  offerDonation,
  REQUEST_COMPLETED,
  type RequestStatus,
  partnerOf,
  subscribeDonations,
  updateDonation,
  type Donation,
  type DonationAction,
  type DonationStatus,
} from "~/lib/donations"
import { cn } from "~/lib/utils"
import { Badge } from "~/components/ui/badge"
import { Button } from "~/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog"

async function getUsername(uid: string) {
  const user = await getDoc(doc(db, "users", uid))
  return `${user.data()?.firstName ?? ""} ${user.data()?.lastName ?? ""}`.trim() || "Unknown user"
}

function useUsername(uid: string | undefined) {
  const [name, setName] = useState<string | null>(null)
  useEffect(() => {
    setName(null)
    if (uid) getUsername(uid).then(setName)
  }, [uid])
  return name
}

// one live donation, so both users see the same status
function useDonation(id: string | null) {
  const [donation, setDonation] = useState<Donation | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setDonation(null)
    setError(null)
    if (!id) return
    return onSnapshot(doc(db, "donations", id), (snapshot) => {
      setDonation(snapshot.exists() ? fromSnapshot(snapshot) : null)
    }, (error) => {
      console.error(`donations/${id}:`, error)
      setError("Could not load this donation")
    })
  }, [id])
  return { donation, error }
}

// every donation the user gives or receives, kept up to date
export function useDonations(uid: string | undefined) {
  const [donations, setDonations] = useState<Donation[]>([])
  useEffect(() => {
    if (!uid) return
    return subscribeDonations(db, uid, setDonations)
  }, [uid])
  return donations
}

const statusStyles: Record<DonationStatus, string> = {
  requested: "bg-background text-foreground",
  accepted: "bg-primary text-primary-foreground",
  rejected: "bg-destructive/10 text-destructive",
  cancelled: "bg-muted text-muted-foreground line-through",
  disputed: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  completed: "bg-emerald-600/15 text-emerald-700 dark:text-emerald-400",
  inactive: "bg-muted text-muted-foreground",
}

export function DonationStatusBadge({ status }: { status: DonationStatus }) {
  // outline has no background of its own, so each status sets its own colors
  return <Badge variant="outline" className={statusStyles[status]}>{DonationStatusList[status].label}</Badge>
}

function Confirmation({ label, done }: { label: string, done: boolean }) {
  const Icon = done ? CircleCheckIcon : CircleIcon
  return (
    <p className={cn("flex items-center gap-2", done ? "text-foreground" : "text-muted-foreground")}>
      <Icon className={cn("size-4", done && "text-emerald-600")} />
      {label}: {done ? "confirmed" : "not yet"}
    </p>
  )
}

const actionLabels: Record<Exclude<DonationAction, "cancel">, { giver: string, requester: string }> = {
  accept: { giver: "", requester: "Accept" },
  reject: { giver: "", requester: "Reject" },
  confirm: { giver: "I sent the items", requester: "I received the items" },
}

type DonationDialogProps = {
  donationId: string | null
  onOpenChange: (open: boolean) => void
}

export function DonationDialog({ donationId, onOpenChange }: DonationDialogProps) {
  const { user } = useContext(UserContext)
  const navigate = useNavigate()
  const { donation, error: loadError } = useDonation(donationId)
  const uid = user?.uid ?? ""
  const partnerUid = donation ? partnerOf(donation, uid) : undefined
  const partnerName = useUsername(partnerUid)
  const [pending, setPending] = useState<DonationAction | null>(null)
  const [confirmingCancel, setConfirmingCancel] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setConfirmingCancel(false)
    setError(null)
  }, [donationId, donation?.status])

  const isGiver = donation?.giverUid === uid
  const role = isGiver ? "giver" : "requester"
  const actions = donation ? getAllowedActions(donation, uid) : []
  const canCancel = actions.includes("cancel")
  // cancelling after a delivery confirmation opens a dispute instead
  const cancelLabel = donation?.giverSent || donation?.requesterReceived ? "Report a problem" : "Cancel donation"

  async function run(action: DonationAction) {
    if (!donation || pending) return
    setPending(action)
    setError(null)
    try {
      await updateDonation(db, uid, donation.id, action)
    } catch (error) {
      console.error(error)
      setError(error instanceof Error && error.message.startsWith("This donation")
        ? error.message
        : "Something went wrong, please try again")
    } finally {
      setPending(null)
      setConfirmingCancel(false)
    }
  }

  function openChat() {
    if (!partnerUid) return
    onOpenChange(false)
    navigate(`/chat/${partnerUid}`)
  }

  return (
    <Dialog open={donationId !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {!donation ? "Donation" : !isClosed(donation.status)
              ? (isGiver ? "You have an unfinished donation" : "A donation offer for you")
              : `Donation ${DonationStatusList[donation.status].label.toLowerCase()}`}
          </DialogTitle>
          <DialogDescription>
            {donation ? DonationStatusList[donation.status].description : loadError ?? "Loading..."}
          </DialogDescription>
        </DialogHeader>
        {donation && (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2">
              <p className="text-muted-foreground">{isGiver ? "To" : "From"}</p>
              <p className="font-medium">{partnerName ?? "..."}</p>
              <p className="text-muted-foreground">Item</p>
              <p className="font-medium break-words">{donation.postTitle}</p>
              <p className="text-muted-foreground">Status</p>
              <DonationStatusBadge status={donation.status} />
            </div>
            {["accepted", "disputed", "completed"].includes(donation.status) && (
              <div className="flex flex-col gap-1 rounded-lg border p-3">
                <Confirmation label={isGiver ? "You sent the items" : "Giver sent the items"} done={donation.giverSent} />
                <Confirmation label={isGiver ? "Requester received them" : "You received them"} done={donation.requesterReceived} />
              </div>
            )}
            {donation.status === "completed" && donation.closedAt && (
              <p className="text-xs text-muted-foreground">
                Completed on {donation.closedAt.toLocaleDateString("en-GB")}. It leaves your active donations after 3 days.
              </p>
            )}
            {confirmingCancel && (
              <div className="flex flex-col gap-2 rounded-lg border border-destructive/30 p-3">
                <p>
                  {cancelLabel === "Cancel donation"
                    ? "Cancel this donation? This can't be undone."
                    : "Someone has already confirmed delivery, so this will mark the donation as disputed until it's resolved."}
                </p>
                <div className="flex gap-2">
                  <Button variant="destructive" disabled={pending !== null} onClick={() => run("cancel")}>
                    {pending === "cancel" ? "Working..." : `Yes, ${cancelLabel.toLowerCase()}`}
                  </Button>
                  <Button variant="outline" disabled={pending !== null} onClick={() => setConfirmingCancel(false)}>Keep it</Button>
                </div>
              </div>
            )}
            {error && <p className="text-destructive">{error}</p>}
          </div>
        )}
        <DialogFooter className="flex-wrap">
          {partnerUid && <Button variant="outline" onClick={openChat}>Open chat</Button>}
          {canCancel && !confirmingCancel && (
            <Button variant="destructive" disabled={pending !== null} onClick={() => setConfirmingCancel(true)}>
              {cancelLabel}
            </Button>
          )}
          {actions.filter((action) => action !== "cancel").map((action) => (
            <Button
              key={action}
              variant={action === "reject" ? "outline" : "default"}
              disabled={pending !== null}
              onClick={() => run(action)}
            >
              {pending === action ? "Working..." : actionLabels[action][role]}
            </Button>
          ))}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

type GiftButtonProps = {
  post: { id: string, uid: string, title: string, status: RequestStatus }
  className?: string
}

// offers the request's items, or shows the donation already offered for it
export function GiftButton({ post, className }: GiftButtonProps) {
  const { user } = useContext(UserContext)
  const navigate = useNavigate()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [donationId, setDonationId] = useState<string | null>(null)

  async function gift() {
    if (!user) {
      navigate("/login")
      return
    }
    if (pending) return
    setPending(true)
    setError(null)
    try {
      const { id, created } = await offerDonation(db, user.uid, post)
      if (created) {
        // the chat page opens the donation dialog on top of the conversation
        navigate(`/chat/${post.uid}?donation=${id}`)
      } else {
        setDonationId(id)
      }
    } catch (error) {
      console.error(error)
      setError(error instanceof Error && error.message === REQUEST_COMPLETED
        ? error.message
        : "Could not send your offer. The request may have been removed or fulfilled, or one of you has blocked the other")
    } finally {
      setPending(false)
    }
  }

  if (user?.uid === post.uid) return null
  if (post.status === "completed") {
    return <Button type="button" className={className} disabled>Fulfilled</Button>
  }
  return (
    <>
      <Button type="button" className={className} disabled={pending} onClick={gift}>
        {pending ? "Sending offer..." : "Gift"}
      </Button>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <DonationDialog donationId={donationId} onOpenChange={(open) => !open && setDonationId(null)} />
    </>
  )
}

type DonationListProps = {
  uid: string
  // only donations with this user, as on their chat page
  partnerUid?: string
  onOpen: (id: string) => void
  // shown when there is nothing to list
  empty?: React.ReactNode
}

export function DonationList({ uid, partnerUid, onOpen, empty = null }: DonationListProps) {
  const donations = useDonations(uid)
  const [names, setNames] = useState<Record<string, string>>({})
  // compared with the server's closedAt on every render, not a timer
  const visible = donations.filter((donation) =>
    isVisible(donation) && (!partnerUid || partnerOf(donation, uid) === partnerUid))
  const partners = [...new Set(visible.map((donation) => partnerOf(donation, uid)))].join(",")
  // pending offers are checked when they appear, and again whenever one of the user's
  // donations completes, as that may have fulfilled their request
  const pending = donations.filter((donation) => donation.status === "requested")
  const checkKey = donations
    .filter((donation) => donation.status === "requested" || donation.status === "completed")
    .map((donation) => `${donation.id}:${donation.status}`).join(",")

  useEffect(() => {
    if (pending.length > 0) closeInactiveOffers(db, pending)
  }, [checkKey])

  useEffect(() => {
    const missing = partners.split(",").filter((partner) => partner && !(partner in names))
    if (missing.length === 0) return
    Promise.all(missing.map(async (partner) => [partner, await getUsername(partner)] as const))
      .then((entries) => setNames((names) => ({ ...names, ...Object.fromEntries(entries) })))
  }, [partners])

  if (visible.length === 0) return empty
  return (
    <div className="flex flex-col gap-1">
      {visible.map((donation) => {
        const isGiver = donation.giverUid === uid
        const partner = partnerOf(donation, uid)
        return (
          <button
            key={donation.id}
            type="button"
            onClick={() => onOpen(donation.id)}
            className={cn("flex items-center justify-between gap-3 rounded-lg p-2 text-left hover:bg-muted",
              donation.status === "inactive" && "opacity-60")}
          >
            <span className="min-w-0">
              <span className="block truncate font-medium">{donation.postTitle}</span>
              <span className="block truncate text-sm text-muted-foreground">
                {isGiver ? "To" : "From"} {names[partner] ?? "..."}
              </span>
            </span>
            <DonationStatusBadge status={donation.status} />
          </button>
        )
      })}
    </div>
  )
}
