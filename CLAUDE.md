# Trading-app
This app is made for people in need. The main function of this website is 
1. trading - One user proposes an exchange, specifying what they have to give and what they want in return. Another user can then accept the trade. Both sides will then perform the exchange in real life.
2. giving - One user lists some things they want to give away. Another user can then accept the donation, and the giver will send the things to them in real life.
3. receiving - One user requests some things they need. Another user can then accept the request, and send the requested items to them in real life.

# workflow
1. trading
    1. A user creates an exchange post specifying what they offer and what they want in return.
    2. Another user sends an exchange proposal.
    3. The post owner accepts or rejects the proposal.
    4. If accepted, the agreed quantities are reserved and both users can communicate through chat.
    5. Both users arrange the exchange and upload proof that they sent and received the items.
    6. Both users confirm that the exchange is complete.
    7. If either user reports that the exchange failed, the transaction is cancelled and the reserved quantities are restored.
    8. If either user blocks the other, the system prevents further messages. Any active exchange follows the cancellation process.
2. giving
    1. A user creates a donation post specifying the items and quantities they want to give away.
    2. Another user requests the donation.
    3. The giver accepts or rejects the request.
    4. If accepted, the agreed quantity is reserved and both users can communicate through chat.
    5. The giver sends the items and uploads proof. The recipient uploads proof of receiving them.
    6. Both users confirm that the donation is complete.
    7. If the donation fails, the transaction is cancelled and the reserved quantity is restored.
    8. If either user blocks the other, the system prevents further messages. Any active donation follows the cancellation process.
3. recieving
    1. A user creates a request post specifying the items and quantities they need.
    2. Another user offers to provide the requested items.
    3. The requester accepts or rejects the offer.
    4. If accepted, the agreed quantity is reserved and both users can communicate through chat.
    5. The provider sends the items and uploads proof. The requester uploads proof of receiving them.
    6. Both users confirm that the request is complete.
    7. If the request fails, the transaction is cancelled and the reserved quantity is restored.
    8. If either user blocks the other, the system prevents further messages. Any active request follows the cancellation process.
4. Special Case Disputes
    1. If one user confirms completion but the other reports a problem, the transaction enters a disputed state.
    2. Both users can submit their proof for review.
    3. The system keeps the items reserved until the dispute is resolved.
    4. If the transaction is verified as complete, the system finalizes it.
    5. If the transaction is verified as unsuccessful, the system cancels it and restores the reserved quantities.

# Development Environment
Conda environment named "websites"

# UI library
shadcn: https://ui.shadcn.com

# Test
1. Typecheck
2. Unit Test
3. Rule Test
4. E2E Test
Note: E2E test takes a very long time to finish so ask me before you run a full test. Running a small subset is fine.

# Firestore Database Schema

## Collections: users

Path: /users/{uid}

Fields:
- country: string
- createdAt: timestamp
- email: string
- firstName: string
- lastName: string
- phoneNumber: string

### Subcollection: blocked

Path: /users/{uid}/blocked/{blockedUid}

Users that {uid} has blocked from sending them messages.

Fields:
- createdAt: timestamp

## Collections: rateLimits

Path: /rateLimits/{uid}

Written in the same batch as every chat message; the rules reject a message sent less than 2 seconds after the previous one.

Fields:
- lastMessageAt: timestamp

## Collections: chatUploads

Path: /chatUploads/{uid}

Reserves the next chat photo or video {uid} uploads. storage.rules only accepts the file reserved here, and firestore.rules limits reservations to 50 per window; a new window can only start a day after the last one started. Can't be deleted.

Fields:
- to: string (uid of the receiver, who must exist and not have blocked {uid})
- messageId: string (id of the message the file belongs to)
- windowStart: timestamp
- count: number (reservations made in this window, 1 to 50)

## Collections: postUploads

Path: /postUploads/{uid}

The same for post photos and videos: reserves the next post {uid} uploads files for and how many, with its own limit of 50 files per window. Can't be deleted.

Fields:
- postId: string
- files: number (1 to 5)
- windowStart: timestamp
- count: number (files reserved in this window, 1 to 50)

## Collections: posts

Path: /posts/{postId}

Owners can delete their posts, except a request that is reserved or completed: its status is what limits it to one donation, so it has to stay.

Fields:
- content: string
- timestamp: timestamp
- title: string
- uid: string
- type: string ("exchange", "donation", "request")
- mediaPaths: array[string] (storage paths of the post's photos and videos, max size = 5)
- mediaTypes: array[string] (same length as mediaPaths: "image" or "video" for each)
- status: string ("open", "reserved", "completed"; every new post is created as "open", and the rules require it. The home page only queries posts whose status is "open", using the index in firestore.indexes.json, so a post without one never shows there; elsewhere a missing status counts as "open". Only request posts change status so far: set to "reserved" in the same transaction in which the owner accepts a donation for it, and back to "open" in the same transaction that cancels that donation; set to "completed" in the same transaction that completes a donation for it. While reserved or completed no one else can offer or accept a donation for it, and the home page hides it. A "partial" status may be added later so several givers can donate toward one goal)
- reservedBy: string (the accepted donation id the request is reserved for, which the rules check; removed when the request reopens)
- completedBy: string (the donation id that completed the request, which the rules check)

## Collections: chats

Path: /chats/{messageId}

chatId is constructed from a sorted concatenation of two uid, so that each chatId can uniquely identify a conversation between 2 unique users.

Fields:
- chatId: string
- timestamp: timestamp
- content: string
- from: string (uid of the sender)
- to: string (uid of the receiver)
- mediaPath: string (optional, a photo or video sent with the message, at chats/{from}/{to}/{messageId}; content may be empty when it is set)
- mediaType: string (set together with mediaPath: "image", "video")

## Collections: donations

Path: /donations/{postId}_{giverUid}_{attempt}

A gift offered for a request post (see app/lib/donations.ts). A new attempt can only be created once the previous one is rejected or cancelled, so a giver never has two open donations for the same request. Once any donation for a request is completed, the post is marked completed in the same write and takes no more offers from anyone; the rules reject completing a donation that leaves its request open. Documents are never deleted; they are the transaction history.

Status flow: requested → accepted | rejected | cancelled | inactive; accepted → cancelled (by the giver only, since they may already have sent the items; or disputed by either side once the giver has confirmed sending) → completed when both confirmations are true. An offer can only be accepted while its request post exists and is open. An offer still requested when its request post is completed by another donation or deleted is closed as inactive by whichever side's donation list sees it first (closeInactiveOffers). Lists (getSection): /exchanges shows one list where open donations (requested, accepted, disputed) are marked Active and rejected and inactive ones are marked Inactive for 3 days after closedAt, then move to /history; cancelled and completed ones go to /history straight away. Each donation is in exactly one list. The chat page shows no donation list, only the donation dialog opened by ?donation={id}.

Fields:
- postId: string
- postTitle: string (copy of the request post's title)
- giverUid: string
- requesterUid: string (the request post's author)
- chatId: string (same chatId as their messages in /chats)
- attempt: number
- status: string ("requested", "accepted", "rejected", "cancelled", "disputed", "completed", "inactive")
- giverSent: boolean (only the giver can set it)
- requesterReceived: boolean (only the requester can set it, and only after giverSent is true)
- createdAt: timestamp
- updatedAt: timestamp
- closedAt: timestamp | null

# Media storage path pattern
posts/{uid}/{postId}/{index}
Notes: maximum photos and videos per post is 5 together. Files are named by their index (0-4), which is how storage.rules enforces the limit. Photos are under 5 MB; videos are compressed in the browser like chat videos (at most 60 s) and are under 20 MB.

posts/... are post photos and videos. Chat photos and videos are stored at chats/{fromUid}/{toUid}/{messageId}, readable only by those two users. They are compressed in the browser before upload (see app/lib/media.ts): photos are at most 1600px, JPEG at quality 0.8, and under 2 MB; videos are at most 60 s and 1280px, about 1.5 Mbps, and under 20 MB. storage.rules enforces the size limits. Each upload is reserved in /chatUploads or /postUploads first. Daily Cloud Functions (functions/index.js) delete chat files that no message points to and post files whose post doesn't exist, once they are older than a day.
