import { auth } from "~/lib/firebase"
import { createFeed, type Feed } from "~/lib/feed"
import type { PostMedia } from "~/lib/post-media"
import { PostMediaList } from "~/components/post-media"
import { useContext, useEffect, useRef, useSyncExternalStore } from "react";
import { UserContext } from "~/lib/context"
import type { Route } from "./+types/home";
import { NavLink, useNavigate, useRevalidator } from "react-router";
import { LoaderCircle } from "lucide-react"
import { LogoutButton } from "~/components/logout-button"
import { Button } from "~/components/ui/button"
import { Field } from "~/components/ui/field"
import { Input } from "~/components/ui/input"
import { Label } from "~/components/ui/label"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "~/components/ui/card"
import { getPostType } from "~/lib/post-types"
import { GiftButton } from "~/components/donations"
import type { RequestStatus } from "~/lib/donations"


export function meta({}: Route.MetaArgs) {
  return [
    { title: "New React Router App" },
    { name: "description", content: "Welcome to React Router!" },
  ];
}

export async function clientLoader() {
  await auth.authStateReady()
  const feed = createFeed(auth.currentUser?.uid)
  await feed.loadMore()
  return feed
}

type PostProps = {
  id: string
  uid: string
  username: string
  type?: string
  status: RequestStatus
  title: string
  timestamp: string
  content: string
  media: PostMedia[]
}

function Post({id, uid, username, type, status, title, timestamp, content, media}: PostProps) {
  // posts made before types existed have no type
  const postType = getPostType(type)
  return(
    <Card className="w-1/2">
      <CardHeader>
        <CardTitle>
          <NavLink to={`/profile/${uid}`} className="hover:underline">{username}</NavLink>
        </CardTitle>
        <CardDescription>
          Posted on {timestamp}
        </CardDescription>
        {postType && (
          <CardAction>
            <span className="rounded-full border px-2.5 py-0.5 text-xs font-medium">{postType.label}</span>
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        <p className="font-semibold">{title}</p>
        {content}
        <PostMediaList media={media} />
      </CardContent>
      <CardFooter className="flex-col gap-2">
        {type === "request" ? (
          <GiftButton post={{id, uid, title, status}} className="w-full" />
        ) : (
          <Button type="submit" className="w-full">
            {postType?.accept ?? "Accept"}
          </Button>
        )}
        <Button variant="outline" className="w-full">
          Decline
        </Button>
      </CardFooter>
    </Card>
  )
}

// how far below the screen the end of the list can be when the next batch starts loading
const LOAD_AHEAD = "600px"

function PostFeed({ feed }: { feed: Feed }) {
  const state = useSyncExternalStore(feed.subscribe, feed.getState, feed.getState)
  const { posts, status } = state
  const endRef = useRef<HTMLDivElement>(null)

  // observing again after every batch reports the end's position again, so loading continues
  // when a batch was too short to push it off the screen, until the feed pauses itself
  // after an error or a pause only the button loads more
  useEffect(() => {
    if (state.status !== "idle" || !endRef.current) return
    const observer = new IntersectionObserver((entries) => {
      const end = entries.at(-1)
      if (end) feed.reportEnd(end.isIntersecting)
    }, { rootMargin: `0px 0px ${LOAD_AHEAD} 0px` })
    observer.observe(endRef.current)
    return () => observer.disconnect()
  }, [feed, state])

  return (
    <div className="w-full flex flex-col gap-4 items-center justify-center">
      {posts.map((post) => (
        <Post key={post.id} id={post.id} uid={post.uid} username={post.username} type={post.type} status={post.status} title={post.title} timestamp={post.timestamp.toDate().toLocaleDateString("en-GB")} content={post.content} media={post.media}/>
      ))}
      <div ref={endRef} />
      {status === "loading" && (
        <div role="status" className="flex items-center gap-2 pb-4 text-sm text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" aria-hidden />
          Loading posts...
        </div>
      )}
      {status === "paused" && (
        <Button type="button" variant="outline" className="mb-4" onClick={() => feed.loadMore()}>Load more</Button>
      )}
      {status === "error" && (
        <div role="alert" className="flex flex-col items-center gap-2 pb-4">
          <p className="text-sm text-destructive">Could not load posts. Check your connection and try again</p>
          <Button type="button" variant="outline" onClick={() => feed.loadMore()}>Retry</Button>
        </div>
      )}
      {status === "done" && posts.length === 0 && (
        <p className="text-sm text-muted-foreground">No posts yet</p>
      )}
    </div>
  )
}

export default function Home({loaderData}: Route.ComponentProps) {
  const {user, loading} = useContext(UserContext)
  const navigate = useNavigate()
  const { revalidate } = useRevalidator()
  // signing in or out in another tab changes the user here without a navigation, so the loader
  // has to run again to make a feed for the new user
  const uid = user?.uid
  useEffect(() => {
    if (!loading && loaderData.uid !== uid) revalidate()
  }, [loading, loaderData, uid, revalidate])
  if( loading) {return null}
  return (
    <>
      <div id="top-bar" className="flex gap-5 me-5 mt-3 justify-end">
        {user? (
          <>
            <NavLink to="/" className="text-red-500">home</NavLink>
            <NavLink to="/exchanges">exchanges</NavLink>
            <NavLink to="/chat">chat</NavLink>
            <NavLink to="/history">history</NavLink>
            <NavLink to="/profile">profile</NavLink>
            <NavLink to="/settings">settings</NavLink>
            <LogoutButton />
          </>
        ) : (
          <>
            <NavLink to="/login">login</NavLink>
            <NavLink to="/signup">signup</NavLink>
          </>
        )}
      </div>
      <div className="w-full flex items-center justify-center my-5">
        <Field orientation="horizontal" className="w-1/2">
          <Input type="search" placeholder="Search..." />
          <Button>Search</Button>
          {user && (
            <Button type="button" variant="outline" onClick={() => navigate("/post")}>Post</Button>
          )}
        </Field>
      </div>
      <PostFeed feed={loaderData} />
    </>
  );

}
