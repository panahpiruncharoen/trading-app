import type { PostMedia } from "~/lib/post-media"

// the photos and videos attached to a post
export function PostMediaList({ media }: { media: PostMedia[] }) {
  if (media.length === 0) return null
  return (
    <div className="flex flex-wrap gap-2 mt-3">
      {media.map(({ url, type }) => type === "video" ? (
        <video key={url} src={url} controls playsInline preload="metadata" className="h-24 max-w-full rounded-lg border bg-black" />
      ) : (
        <a key={url} href={url} target="_blank" rel="noreferrer">
          <img src={url} alt="" className="size-24 rounded-lg border object-cover" />
        </a>
      ))}
    </div>
  )
}
