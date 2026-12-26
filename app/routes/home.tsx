import { auth } from "~/lib/firebase"
import { createFeed, getSearchTerms, type Feed, type PostList } from "~/lib/feed"
import { DEFAULT_RADIUS, formatDistance, getPosition, RadiusList, type Coordinates } from "~/lib/location"
import type { PostMedia } from "~/lib/post-media"
import { PostMediaList } from "~/components/post-media"
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { UserContext } from "~/lib/context"
import type { Route } from "./+types/home";
import { NavLink, useNavigate } from "react-router";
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
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select"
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
  distanceKm?: number
}

function Post({id, uid, username, type, status, title, timestamp, content, media, distanceKm}: PostProps) {
  // posts made before types existed have no type
  const postType = getPostType(type)
  return(
    <Card className="w-1/2">
      <CardHeader>
        <CardTitle>
          <NavLink to={`/profile/${uid}`} className="hover:underline">{username}</NavLink>
        </CardTitle>
        <CardDescription>
          Posted on {timestamp}{distanceKm !== undefined && ` · ${formatDistance(distanceKm)}`}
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

function PostFeed({ feed, emptyMessage = "No posts yet" }: { feed: PostList, emptyMessage?: string }) {
  const state = useSyncExternalStore(feed.subscribe, feed.getState, feed.getState)
  const { posts, status } = state
  const endRef = useRef<HTMLDivElement>(null)

  // observing again after every batch reports the end's position again, so loading continues
  // when a batch was too short to push it off the screen
  // after an error only the retry button loads more
  useEffect(() => {
    if (state.status !== "idle" || !endRef.current) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.at(-1)?.isIntersecting) feed.loadMore()
    }, { rootMargin: `0px 0px ${LOAD_AHEAD} 0px` })
    observer.observe(endRef.current)
    return () => observer.disconnect()
  }, [feed, state])

  return (
    <div className="w-full flex flex-col gap-4 items-center justify-center">
      {posts.map((post) => (
        <Post key={post.id} id={post.id} uid={post.uid} username={post.username} type={post.type} status={post.status} title={post.title} timestamp={post.timestamp.toDate().toLocaleDateString("en-GB")} content={post.content} media={post.media} distanceKm={post.distanceKm}/>
      ))}
      <div ref={endRef} />
      {status === "loading" && (
        <div role="status" className="flex items-center gap-2 pb-4 text-sm text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" aria-hidden />
          Loading posts...
        </div>
      )}
      {status === "error" && (
        <div role="alert" className="flex flex-col items-center gap-2 pb-4">
          <p className="text-sm text-destructive">Could not load posts. Check your connection and try again</p>
          <Button type="button" variant="outline" onClick={() => feed.loadMore()}>Retry</Button>
        </div>
      )}
      {status === "done" && posts.length === 0 && (
        <p className="text-sm text-muted-foreground">{emptyMessage}</p>
      )}
    </div>
  )
}

const SearchModeList = [
  { label: "Terms", value: "terms" },
  { label: "Near Me", value: "near" },
] as const
type SearchMode = typeof SearchModeList[number]["value"]

type Results = {
  list: PostList
  summary: string
  emptyMessage: string
  // where a Near Me search was made from
  origin?: Coordinates
}

// the search bar and the posts below it: every post, or the results of the last search
function PostSearch({ feed, canPost }: { feed: Feed, canPost: boolean }) {
  const navigate = useNavigate()
  const [mode, setMode] = useState<SearchMode>("terms")
  const [text, setText] = useState("")
  const [radius, setRadius] = useState(DEFAULT_RADIUS)
  const [results, setResults] = useState<Results | null>(null)
  const [locating, setLocating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // counts searches, so a location that arrives after the user moved on is ignored
  const latest = useRef(0)

  function reset() {
    latest.current++
    setLocating(false)
    setError(null)
  }

  function showAll() {
    reset()
    setResults(null)
    setText("")
  }

  function showNear(origin: Coordinates, radiusKm: number) {
    const list = feed.near(origin, radiusKm)
    list.loadMore()
    setResults({
      list,
      origin,
      summary: `Posts within ${radiusKm} km, nearest first. Posts without a location aren't included`,
      emptyMessage: `No posts found within ${radiusKm} km. Try a longer distance`,
    })
  }

  function searchTerms() {
    // an empty search goes back to every post
    if (getSearchTerms(text).length === 0) return showAll()
    reset()
    const list = feed.search(text)
    list.loadMore()
    setResults({
      list,
      summary: `Results for "${text.trim()}"`,
      emptyMessage: `No posts match "${text.trim()}"`,
    })
  }

  async function searchNear() {
    reset()
    const search = latest.current
    setLocating(true)
    try {
      const origin = await getPosition()
      if (search !== latest.current) return
      showNear(origin, radius)
    } catch (error) {
      if (search !== latest.current) return
      setResults(null)
      setError(error instanceof Error ? error.message : "Your location isn't available right now")
    }
    setLocating(false)
  }

  function onSubmit(event: React.FormEvent) {
    event.preventDefault()
    if (mode === "near") searchNear()
    else searchTerms()
  }

  function changeMode(next: SearchMode) {
    reset()
    setMode(next)
  }

  function changeRadius(next: number) {
    setRadius(next)
    // results on screen follow the distance, from the position they were made from
    if (results?.origin) showNear(results.origin, next)
  }

  return (
    <>
      <div className="w-full flex flex-col items-center justify-center gap-2 my-5">
        <form role="search" onSubmit={onSubmit} className="w-1/2">
          <Field orientation="horizontal">
            <Select items={SearchModeList} value={mode} onValueChange={(value) => value && changeMode(value)}>
              <SelectTrigger aria-label="Search by">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {SearchModeList.map((item) => (
                    <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {mode === "terms" ? (
              <Input type="search" aria-label="Search posts" placeholder="Search..." value={text} onChange={(event) => setText(event.target.value)} />
            ) : (
              <Select items={RadiusList} value={radius} onValueChange={(value) => value && changeRadius(value)}>
                <SelectTrigger aria-label="Distance" className="flex-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {RadiusList.map((item) => (
                      <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            )}
            <Button type="submit" disabled={locating}>{locating ? "Locating..." : "Search"}</Button>
            {canPost && (
              <Button type="button" variant="outline" onClick={() => navigate("/post")}>Post</Button>
            )}
          </Field>
        </form>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {results && (
          <div className="flex w-1/2 items-center justify-between gap-2 text-sm text-muted-foreground">
            <p>{results.summary}</p>
            <Button type="button" variant="link" size="sm" onClick={showAll}>Show all</Button>
          </div>
        )}
      </div>
      <PostFeed feed={results?.list ?? feed} emptyMessage={results?.emptyMessage} />
    </>
  )
}

export default function Home({loaderData}: Route.ComponentProps) {
  const {user, loading} = useContext(UserContext)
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
      <PostSearch feed={loaderData} canPost={!!user} />
    </>
  );

}
