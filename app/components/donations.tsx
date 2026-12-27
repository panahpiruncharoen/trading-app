import { useContext, useEffect, useState } from "react"
import { useNavigate } from "react-router"
import { doc, getDoc, onSnapshot } from "firebase/firestore"
import { CheckIcon, CircleAlertIcon, GiftIcon, HandshakeIcon, PackageCheckIcon, TruckIcon, XIcon, type LucideIcon } from "lucide-react"
import { db } from "~/lib/firebase"
import { UserContext } from "~/lib/context"
import {
  DonationStatusList,
  fromSnapshot,
  getAllowedActions,
  isClosed,
  getSection,
  nextSectionChange,
  closeInactiveOffers,
  offerDonation,
  REQUEST_COMPLETED,
  REQUEST_RESERVED,
  type RequestStatus,
  partnerOf,
  subscribeDonations,
  updateDonation,
  type Donation,
  type DonationAction,
  type DonationSection,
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

type StepState = "done" | "current" | "upcoming" | "stopped" | "disputed"

type Step = {
  key: "offered" | "accepted" | "sent" | "received" | "completed"
  icon: LucideIcon
  label: string
  // shown under the label, depending on how far the donation has got
  detail?: string
}

// the donation as a parcel tracker: each step is done, in progress, or still to come;
// a closed donation stops at the step it didn't get past
function getSteps(donation: Donation, isGiver: boolean, partner: string) {
  const { status, giverSent, requesterReceived } = donation
  const accepted = ["accepted", "disputed", "completed"].includes(status)
  const steps: Step[] = [
    { key: "offered", icon: GiftIcon, label: "Offer made",
      detail: isGiver ? `You offered the items to ${partner}` : `${partner} offered you the items` },
    { key: "accepted", icon: HandshakeIcon, label: "Offer accepted",
      detail: accepted ? undefined : isGiver ? `Waiting for ${partner} to accept` : "Accept the offer to continue" },
    { key: "sent", icon: TruckIcon, label: "Items sent",
      detail: giverSent ? undefined : isGiver ? "Press \"I sent the items\" once they're on the way" : `Waiting for ${partner} to send the items` },
    { key: "received", icon: PackageCheckIcon, label: "Items received",
      detail: requesterReceived ? undefined : isGiver ? `Waiting for ${partner} to confirm they arrived` : "Press \"I received the items\" once they arrive" },
    { key: "completed", icon: CheckIcon, label: "Donation completed" },
  ]
  const done = [true, accepted, giverSent, requesterReceived, status === "completed"]
  // the first step not yet done is where the donation is now
  const at = done.indexOf(false)
  return steps.map((step, index): Step & { state: StepState } => {
    if (done[index]) return { ...step, detail: index === 0 ? step.detail : undefined, state: "done" }
    if (index !== at) return { ...step, detail: undefined, state: "upcoming" }
    if (status === "disputed") return { ...step, detail: DonationStatusList.disputed.description, state: "disputed" }
    if (isClosed(status)) {
      return { ...step, label: DonationStatusList[status].label, detail: DonationStatusList[status].description, state: "stopped" }
    }
    return { ...step, state: "current" }
  })
}

const stepStyles: Record<StepState, { dot: string, label: string }> = {
  done: { dot: "border-emerald-600 bg-emerald-600 text-white", label: "text-foreground" },
  current: { dot: "border-primary bg-background text-primary ring-4 ring-primary/15", label: "font-medium text-foreground" },
  upcoming: { dot: "border-border bg-background text-muted-foreground", label: "text-muted-foreground" },
  stopped: { dot: "border-destructive bg-destructive text-white", label: "font-medium text-destructive" },
  disputed: { dot: "border-amber-500 bg-amber-500 text-white", label: "font-medium text-amber-700 dark:text-amber-400" },
}

function DonationTracker({ donation, isGiver, partner }: { donation: Donation, isGiver: boolean, partner: string }) {
  const steps = getSteps(donation, isGiver, partner)
  // nothing after a stopped step will happen, so it isn't shown
  const shown = steps.slice(0, steps.findIndex((step) => step.state === "stopped") + 1 || steps.length)
  return (
    <ol aria-label="Donation progress" className="flex flex-col rounded-lg border p-3">
      {shown.map((step, index) => {
        const Icon = step.state === "done" ? CheckIcon
          : step.state === "stopped" ? XIcon
          : step.state === "disputed" ? CircleAlertIcon
          : step.icon
        const last = index === shown.length - 1
        return (
          <li key={step.key} data-step={step.key} data-state={step.state} className="flex gap-3">
            <div className="flex flex-col items-center">
              <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-full border-2 transition-colors",
                stepStyles[step.state].dot)}>
                <Icon className="size-3.5" strokeWidth={3} />
              </span>
              {!last && (
                <span className={cn("my-1 w-0.5 flex-1 rounded-full",
                  step.state === "done" && shown[index + 1].state === "done" ? "bg-emerald-600"
                    : step.state === "done" ? "bg-gradient-to-b from-emerald-600 to-border" : "bg-border")} />
              )}
            </div>
            <div className={cn("min-w-0 pt-0.5", !last && "pb-4")}>
              <p className={cn("text-sm", stepStyles[step.state].label)}>{step.label}</p>
              {step.detail && <p className="text-xs text-muted-foreground">{step.detail}</p>}
              {step.key === "offered" && donation.createdAt && (
                <p className="text-xs text-muted-foreground">{donation.createdAt.toLocaleDateString("en-GB")}</p>
              )}
              {step.key === "completed" && step.state === "done" && donation.closedAt && (
                <p className="text-xs text-muted-foreground">{donation.closedAt.toLocaleDateString("en-GB")}</p>
              )}
            </div>
          </li>
        )
      })}
    </ol>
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
            <DonationTracker donation={donation} isGiver={isGiver} partner={partnerName ?? "..."} />
            {donation.status === "completed" && donation.closedAt && (
              <p className="text-xs text-muted-foreground">
                Completed on {donation.closedAt.toLocaleDateString("en-GB")}. It is listed in your History.
              </p>
            )}
            {!isGiver && donation.status === "accepted" && !donation.giverSent && (
              <p className="text-xs text-muted-foreground">
                {partnerName ?? "The giver"} may already have sent the items, so only they can cancel now.
                Once they mark the items as sent, you can report a problem if they don't arrive.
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
      setError(error instanceof Error && [REQUEST_COMPLETED, REQUEST_RESERVED].includes(error.message)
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

// the user's donations split into the sections of getSection, kept up to date; a donation
// moves from inactive to history while the page is open, when its 3 days are up
export function useDonationSections(uid: string) {
  const donations = useDonations(uid)
  const [now, setNow] = useState(() => Date.now())
  // pending offers are checked when they appear, and again whenever one of the user's
  // donations completes, as that may have fulfilled their request
  const checkKey = donations
    .filter((donation) => donation.status === "requested" || donation.status === "completed")
    .map((donation) => `${donation.id}:${donation.status}`).join(",")

  useEffect(() => {
    const pending = donations.filter((donation) => donation.status === "requested")
    if (pending.length > 0) closeInactiveOffers(db, pending)
  }, [checkKey])

  const current = Math.max(now, Date.now())
  const next = nextSectionChange(donations, current)
  useEffect(() => {
    if (next === null) return
    // setTimeout overflows past about 24.8 days; a section change is at most 3 days away
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()) + 1000)
    return () => clearTimeout(timer)
  }, [next])

  const sections: Record<DonationSection, Donation[]> = { active: [], inactive: [], history: [] }
  const section = new Map<string, DonationSection>()
  for (const donation of donations) {
    const key = getSection(donation, current)
    sections[key].push(donation)
    section.set(donation.id, key)
  }
  // the exchanges page lists active and inactive donations together, newest change first
  const listed = donations.filter((donation) => section.get(donation.id) !== "history")
  return { ...sections, current: listed, section }
}

type DonationListProps = {
  uid: string
  donations: Donation[]
  onOpen: (id: string) => void
  // when given, each row is marked with its section, as Active or Inactive
  section?: Map<string, DonationSection>
  // shown when there is nothing to list
  empty?: React.ReactNode
}

export function DonationList({ uid, donations, onOpen, section, empty = null }: DonationListProps) {
  const [names, setNames] = useState<Record<string, string>>({})
  const partners = [...new Set(donations.map((donation) => partnerOf(donation, uid)))].join(",")

  useEffect(() => {
    const missing = partners.split(",").filter((partner) => partner && !(partner in names))
    if (missing.length === 0) return
    Promise.all(missing.map(async (partner) => [partner, await getUsername(partner)] as const))
      .then((entries) => setNames((names) => ({ ...names, ...Object.fromEntries(entries) })))
  }, [partners])

  if (donations.length === 0) return empty
  return (
    <div className="flex flex-col gap-1">
      {donations.map((donation) => {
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
                {section?.has(donation.id) && <> · {section.get(donation.id) === "active" ? "Active" : "Inactive"}</>}
              </span>
            </span>
            <DonationStatusBadge status={donation.status} />
          </button>
        )
      })}
    </div>
  )
}
