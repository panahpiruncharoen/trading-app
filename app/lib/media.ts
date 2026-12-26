// photos and videos are shrunk in the browser before upload, so they don't fill up storage
// keep the byte limits in sync with storage.rules
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024
export const MAX_VIDEO_BYTES = 20 * 1024 * 1024
export const MAX_VIDEO_SECONDS = 60
// longest side, in pixels
export const IMAGE_MAX_SIDE = 1600
export const VIDEO_MAX_SIDE = 1280
export const IMAGE_QUALITY = 0.8
// about 12 MB for a full minute
export const VIDEO_BITS_PER_SECOND = 1_500_000
export const AUDIO_BITS_PER_SECOND = 96_000

export type MediaType = "image" | "video"

export function mediaTypeOf(contentType: string): MediaType | null {
  if (contentType.startsWith("image/")) return "image"
  if (contentType.startsWith("video/")) return "video"
  return null
}

// the last check before upload, after compression; null when the file can be sent
export function mediaProblem(file: { type: string, size: number }) {
  const type = mediaTypeOf(file.type)
  if (!type) return "Only photos and videos can be sent"
  if (type === "image" && file.size >= MAX_IMAGE_BYTES) return "Photos must be under 2 MB"
  if (type === "video" && file.size >= MAX_VIDEO_BYTES) return "Videos must be under 20 MB"
  return null
}

// scales down to fit max on the longest side, keeping the aspect ratio and never scaling up;
// video encoders need even sizes
export function fitWithin(width: number, height: number, max: number, even = false) {
  const scale = Math.min(1, max / Math.max(width, height))
  const round = (n: number) => even ? Math.max(2, Math.round(n / 2) * 2) : Math.max(1, Math.round(n))
  return { width: round(width * scale), height: round(height * scale) }
}

// whether other people's browsers can be expected to play the video, not just this one: webm, or mp4 with H.264.
// iPhones record .mov, and an mp4 can hold HEVC too, so the codec is read from the file itself
export function playsWidely(type: string, bytes: Uint8Array) {
  const container = type.split(";")[0].trim().toLowerCase()
  if (container === "video/webm") return true
  if (container !== "video/mp4") return false
  // each track has an "stsd" box: its name, 4 bytes of version and flags, a 4-byte count and a 4-byte size, then the codec
  const textAt = (start: number) => String.fromCharCode(...bytes.subarray(start, start + 4))
  for (let i = bytes.indexOf(0x73); i !== -1; i = bytes.indexOf(0x73, i + 1)) {
    if (textAt(i) === "stsd" && ["avc1", "avc3"].includes(textAt(i + 16))) return true
  }
  return false
}

// a small video that plays widely is uploaded as it is, without re-encoding
export function needsReencode(video: { width: number, height: number, size: number, duration: number, playsWidely: boolean }) {
  const bitsPerSecond = (video.size * 8) / video.duration
  return !video.playsWidely
    || Math.max(video.width, video.height) > VIDEO_MAX_SIDE
    || bitsPerSecond > (VIDEO_BITS_PER_SECOND + AUDIO_BITS_PER_SECOND) * 1.25
    || video.size >= MAX_VIDEO_BYTES
}

function renamed(name: string, extension: string) {
  return `${name.replace(/\.[^.]*$/, "") || "file"}.${extension}`
}

// everything below runs in the browser only

export async function compressImage(file: File): Promise<File> {
  // a gif would lose its animation, so a small one is kept as it is
  if (file.type === "image/gif" && file.size < MAX_IMAGE_BYTES) return file
  // EXIF rotation is applied, so phone photos don't come out sideways
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" })
    .catch(() => { throw new Error("This photo can't be opened") })
  const { width, height } = fitWithin(bitmap.width, bitmap.height, IMAGE_MAX_SIDE)
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext("2d")!
  // jpeg has no transparency, so transparent parts become white instead of black
  context.fillStyle = "#fff"
  context.fillRect(0, 0, width, height)
  context.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", IMAGE_QUALITY))
  if (!blob) throw new Error("This photo can't be opened")
  return new File([blob], renamed(file.name, "jpg"), { type: "image/jpeg" })
}

function loadVideo(file: File) {
  const video = document.createElement("video")
  video.preload = "auto"
  video.playsInline = true
  video.src = URL.createObjectURL(file)
  return new Promise<HTMLVideoElement>((resolve, reject) => {
    video.onerror = () => reject(new Error("This video can't be played in your browser"))
    video.onloadedmetadata = () => {
      if (Number.isFinite(video.duration)) return resolve(video)
      // webm recorded in a browser doesn't store its length; seeking past the end makes the browser find it
      video.ontimeupdate = () => {
        video.ontimeupdate = null
        video.currentTime = 0
        video.onseeked = () => {
          video.onseeked = null
          resolve(video)
        }
      }
      video.currentTime = Number.MAX_SAFE_INTEGER
    }
  })
}

// mp4 plays everywhere; browsers that can't record it fall back to webm
function recordingType() {
  const types = ["video/mp4;codecs=avc1,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm"]
  return types.find((type) => MediaRecorder.isTypeSupported(type)) ?? ""
}

const UNCONVERTIBLE = "This video's format may not play for others, and it couldn't be converted. Try an MP4 (H.264) video"

// re-encodes by playing the video into a canvas and recording it, so it takes as long as the video lasts
// and waits while the tab is hidden;
// onProgress gets 0 to 1
export async function compressVideo(file: File, onProgress?: (done: number) => void, signal?: AbortSignal): Promise<File> {
  const video = await loadVideo(file)
  try {
    const duration = video.duration
    if (!Number.isFinite(duration) || duration > MAX_VIDEO_SECONDS) {
      throw new Error(`Videos can be at most ${MAX_VIDEO_SECONDS} seconds long`)
    }
    // a browser without the video's codec may still load its sound, which would re-encode to a black picture
    if (!video.videoWidth || !video.videoHeight) throw new Error("This video can't be played in your browser")
    const tooLarge = file.size >= MAX_VIDEO_BYTES
    // a video over the limit is re-encoded anyway, so it isn't read into memory
    const widely = !tooLarge && playsWidely(file.type, new Uint8Array(await file.arrayBuffer()))
    const source = { width: video.videoWidth, height: video.videoHeight, size: file.size, duration, playsWidely: widely }
    if (!needsReencode(source)) return file
    if (typeof MediaRecorder === "undefined") {
      if (widely) return file
      throw new Error(tooLarge ? "This video is too large to send from this browser" : UNCONVERTIBLE)
    }
    try {
      const result = await reencode(file, video, onProgress, signal)
      // re-encoding rarely makes a video bigger, but if it does the original is better, as long as others can play it
      return widely && result.size >= file.size ? file : result
    } catch (error) {
      if (signal?.aborted) throw error
      // a browser that can't re-encode can still send a video that is under the limit and that others can play
      console.error(error)
      if (widely) return file
      throw new Error(tooLarge ? "This video is too large to send. Try a shorter one" : UNCONVERTIBLE)
    }
  } finally {
    video.pause()
    URL.revokeObjectURL(video.src)
  }
}

async function reencode(file: File, video: HTMLVideoElement, onProgress?: (done: number) => void, signal?: AbortSignal) {
  const { width, height } = fitWithin(video.videoWidth, video.videoHeight, VIDEO_MAX_SIDE, true)
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext("2d")!
  const stream = canvas.captureStream(30)
  // the sound goes into the recording only, not out of the speakers
  const audio = new AudioContext()
  const output = audio.createMediaStreamDestination()
  audio.createMediaElementSource(video).connect(output)
  output.stream.getAudioTracks().forEach((track) => stream.addTrack(track))

  const mimeType = recordingType()
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: VIDEO_BITS_PER_SECOND,
    audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
  })
  const chunks: Blob[] = []
  recorder.ondataavailable = (event) => event.data.size > 0 && chunks.push(event.data)
  const stopped = new Promise<void>((resolve) => { recorder.onstop = () => resolve() })

  let drawing = true
  function draw() {
    if (!drawing) return
    context.drawImage(video, 0, 0, width, height)
    onProgress?.(Math.min(1, video.currentTime / video.duration))
    requestAnimationFrame(draw)
  }
  let fail: (error: unknown) => void = () => {}
  const ended = new Promise<void>((resolve, reject) => {
    video.onended = () => resolve()
    fail = reject
  })
  // a hidden tab stops drawing while the video plays on, which would record a frozen picture,
  // so both wait until the tab is shown again
  function followVisibility() {
    if (document.hidden) {
      video.pause()
      if (recorder.state === "recording") recorder.pause()
      return
    }
    if (recorder.state === "paused") recorder.resume()
    // pausing before playback has started rejects with AbortError; it plays again once the tab is shown
    video.play().catch((error) => { if (error?.name !== "AbortError") fail(error) })
  }
  const abort = () => video.dispatchEvent(new Event("ended"))
  signal?.addEventListener("abort", abort)
  try {
    await audio.resume()
    signal?.throwIfAborted()
    recorder.start(1000)
    document.addEventListener("visibilitychange", followVisibility)
    followVisibility()
    draw()
    await ended
    drawing = false
    document.removeEventListener("visibilitychange", followVisibility)
    recorder.stop()
    await stopped
  } finally {
    drawing = false
    document.removeEventListener("visibilitychange", followVisibility)
    signal?.removeEventListener("abort", abort)
    if (recorder.state !== "inactive") recorder.stop()
    stream.getTracks().forEach((track) => track.stop())
    await audio.close()
  }
  signal?.throwIfAborted()
  const type = (recorder.mimeType || mimeType || "video/webm").split(";")[0]
  const result = new File(chunks, renamed(file.name, type === "video/mp4" ? "mp4" : "webm"), { type })
  if (result.size >= MAX_VIDEO_BYTES) throw new Error("This video is still too large after compressing")
  return result
}

// shrinks a photo or video picked for the chat, or explains why it can't be sent
export async function compressMedia(file: File, onProgress?: (done: number) => void, signal?: AbortSignal) {
  const type = mediaTypeOf(file.type)
  if (!type) throw new Error("Only photos and videos can be sent")
  const result = type === "image" ? await compressImage(file) : await compressVideo(file, onProgress, signal)
  const problem = mediaProblem(result)
  if (problem) throw new Error(problem)
  return result
}
