import { describe, expect, it } from "vitest"
import {
  canDeletePost,
  canOfferAgain,
  getAllowedActions,
  getDonationId,
  getLatest,
  getTransition,
  getSection,
  nextSectionChange,
  partnerOf,
  VISIBLE_AFTER_CLOSING_MS,
  type Donation,
} from "~/lib/donations"

function donation(overrides: Partial<Donation> = {}): Donation {
  return {
    id: "p1_giver_0",
    postId: "p1",
    postTitle: "Rice",
    giverUid: "giver",
    requesterUid: "requester",
    chatId: "giverrequester",
    attempt: 0,
    status: "requested",
    giverSent: false,
    requesterReceived: false,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    closedAt: null,
    ...overrides,
  }
}

describe("getTransition", () => {
  it("lets only the requester accept or reject an offer", () => {
    expect(getTransition(donation(), "requester", "accept")?.status).toBe("accepted")
    expect(getTransition(donation(), "requester", "reject")?.status).toBe("rejected")
    expect(getTransition(donation(), "giver", "accept")).toBeNull()
    expect(getTransition(donation(), "stranger", "reject")).toBeNull()
    expect(getTransition(donation({ status: "accepted" }), "requester", "accept")).toBeNull()
  })

  it("lets either side cancel an offer, but nobody else", () => {
    expect(getTransition(donation(), "giver", "cancel")?.status).toBe("cancelled")
    expect(getTransition(donation(), "requester", "cancel")?.status).toBe("cancelled")
    expect(getTransition(donation(), "stranger", "cancel")).toBeNull()
  })

  it("lets only the giver cancel an accepted donation, as the items may already be on their way", () => {
    expect(getTransition(donation({ status: "accepted" }), "giver", "cancel")?.status).toBe("cancelled")
    expect(getTransition(donation({ status: "accepted" }), "requester", "cancel")).toBeNull()
  })

  it.each(["rejected", "cancelled", "completed", "disputed"] as const)("can't cancel a %s donation", (status) => {
    expect(getTransition(donation({ status }), "giver", "cancel")).toBeNull()
  })

  it("disputes instead of cancelling once someone has confirmed delivery", () => {
    expect(getTransition(donation({ status: "accepted", giverSent: true }), "requester", "cancel")?.status).toBe("disputed")
    expect(getTransition(donation({ status: "accepted", requesterReceived: true }), "giver", "cancel")?.status).toBe("disputed")
  })

  it("lets each side confirm only their own half, once", () => {
    const accepted = donation({ status: "accepted" })
    expect(getTransition(accepted, "giver", "confirm")).toMatchObject({ status: "accepted", giverSent: true })
    expect(getTransition(donation({ status: "accepted", giverSent: true }), "giver", "confirm")).toBeNull()
    expect(getTransition(accepted, "stranger", "confirm")).toBeNull()
  })

  it("lets the requester confirm receipt only after the giver marked the items as sent", () => {
    expect(getTransition(donation({ status: "accepted" }), "requester", "confirm")).toBeNull()
    expect(getTransition(donation({ status: "disputed" }), "requester", "confirm")).toBeNull()
    expect(getAllowedActions(donation({ status: "accepted" }), "requester")).toEqual([])
    expect(getAllowedActions(donation({ status: "accepted", giverSent: true }), "requester")).toEqual(["confirm", "cancel"])
  })

  it("completes when the requester confirms receipt", () => {
    expect(getTransition(donation({ status: "accepted", giverSent: true }), "requester", "confirm")?.status).toBe("completed")
    expect(getTransition(donation({ status: "disputed", giverSent: true }), "requester", "confirm")?.status).toBe("completed")
  })

  it("can't confirm before the offer is accepted or after it is closed", () => {
    for (const status of ["requested", "rejected", "cancelled", "completed"] as const) {
      expect(getTransition(donation({ status }), "giver", "confirm")).toBeNull()
    }
  })
})

describe("getAllowedActions", () => {
  it("offers the requester accept and reject, and the giver only cancel, on a new offer", () => {
    expect(getAllowedActions(donation(), "requester")).toEqual(["accept", "reject", "cancel"])
    expect(getAllowedActions(donation(), "giver")).toEqual(["cancel"])
  })

  it("offers nothing on an offer closed as inactive", () => {
    const inactive = donation({ status: "inactive", closedAt: new Date(0) })
    expect(getAllowedActions(inactive, "requester")).toEqual([])
    expect(getAllowedActions(inactive, "giver")).toEqual([])
  })
})

describe("getSection", () => {
  const now = Date.UTC(2026, 0, 10)
  const closed = (status: Donation["status"], ago: number) => donation({ status, closedAt: new Date(now - ago) })

  it("keeps open donations active however old they are", () => {
    expect(getSection(donation({ status: "requested", updatedAt: new Date(0) }), now)).toBe("active")
    expect(getSection(donation({ status: "accepted", updatedAt: new Date(0) }), now)).toBe("active")
    expect(getSection(donation({ status: "disputed" }), now)).toBe("active")
  })

  it("lists a closed donation as inactive for 3 days, then in history", () => {
    for (const status of ["rejected", "inactive"] as const) {
      expect(getSection(closed(status, VISIBLE_AFTER_CLOSING_MS - 1), now)).toBe("inactive")
      expect(getSection(closed(status, VISIBLE_AFTER_CLOSING_MS), now)).toBe("history")
    }
  })

  it("moves a cancelled or completed donation to history straight away", () => {
    for (const status of ["cancelled", "completed"] as const) {
      expect(getSection(closed(status, 0), now)).toBe("history")
      expect(getSection(donation({ status, closedAt: null }), now)).toBe("history")
    }
  })

  it("treats a just-closed donation without closedAt yet as inactive", () => {
    expect(getSection(donation({ status: "rejected", closedAt: null }), now)).toBe("inactive")
  })
})

describe("nextSectionChange", () => {
  const now = Date.UTC(2026, 0, 10)

  it("is when the earliest inactive donation reaches 3 days", () => {
    const donations = [
      donation({ status: "inactive", closedAt: new Date(now - 1000) }),
      donation({ status: "rejected", closedAt: new Date(now - 5000) }),
      donation({ status: "cancelled", closedAt: new Date(now - 9000) }),
      donation({ status: "accepted" }),
    ]
    expect(nextSectionChange(donations, now)).toBe(now - 5000 + VISIBLE_AFTER_CLOSING_MS)
  })

  it("is null when nothing is inactive", () => {
    expect(nextSectionChange([donation({ status: "accepted" }), donation({ status: "cancelled", closedAt: new Date(now) })], now)).toBeNull()
  })
})

describe("getLatest", () => {
  it("picks the highest attempt", () => {
    expect(getLatest([])).toBeUndefined()
    expect(getLatest([donation({ attempt: 0 }), donation({ attempt: 2 }), donation({ attempt: 1 })])?.attempt).toBe(2)
  })
})

describe("canDeletePost", () => {
  it("keeps only requests that are reserved or completed", () => {
    expect(canDeletePost({ type: "request" })).toBe(true)
    expect(canDeletePost({ type: "request", status: "open" })).toBe(true)
    expect(canDeletePost({ type: "request", status: "reserved" })).toBe(false)
    expect(canDeletePost({ type: "request", status: "completed" })).toBe(false)
    expect(canDeletePost({ type: "donation" })).toBe(true)
    expect(canDeletePost({})).toBe(true)
  })
})

describe("canOfferAgain", () => {
  it("allows a new offer right after a rejected or cancelled one, even while it is still listed", () => {
    expect(canOfferAgain(undefined)).toBe(true)
    expect(canOfferAgain(donation({ status: "rejected", closedAt: new Date() }))).toBe(true)
    expect(canOfferAgain(donation({ status: "cancelled", closedAt: new Date() }))).toBe(true)
  })

  it("keeps the existing donation while it is open, completed or inactive", () => {
    for (const status of ["requested", "accepted", "disputed", "completed", "inactive"] as const) {
      expect(canOfferAgain(donation({ status }))).toBe(false)
    }
  })
})

it("builds the id the rules expect, and finds the other user", () => {
  expect(getDonationId("p1", "giver", 3)).toBe("p1_giver_3")
  expect(partnerOf(donation(), "giver")).toBe("requester")
  expect(partnerOf(donation(), "requester")).toBe("giver")
})
