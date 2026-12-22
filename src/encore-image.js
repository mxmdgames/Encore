// Responsive delivery for hotlinked artist/listing photos.
//
// Owner direction: artist photos stay un-optimized (no recompress,
// no quality downgrade). This only asks known CDNs for the size
// the layout actually displays, via srcset, and always keeps a
// large candidate so retina/zoom never gets a worse image than
// today. Unknown hosts return null srcset: the original URL is
// served untouched, exactly as before.
//
// Known size-parameterized CDNs:
// - Apple mzstatic artwork: /600x600bb.jpg -> any /WxHbb.jpg
// - Wikimedia thumbs: /thumb/.../320px-Name.jpg -> /<w>px-Name.jpg
// - YouTube thumbs: hqdefault (480w) / mqdefault (320w) /
//   sddefault (640w) / maxresdefault (1280w, may 404 -> the
//   <img> onError chain in App.tsx still advances candidates;
//   srcset picks are same-host variants of the same thumbnail)

const MZSTATIC = /\/\d+x\d+bb\.(jpg|jpeg|png|webp)$/i;
const WIKIMEDIA_THUMB = /\/(\d+)px-([^/]+)$/;
const YT_THUMB = /^(https:\/\/i\.ytimg\.com\/vi\/[\w-]+\/)(?:default|mqdefault|hqdefault|sddefault|maxresdefault)\.jpg$/;

/**
 * srcset string for a photo URL at the given candidate widths,
 * or null when the host has no known size scheme.
 */
export function imageSrcSet(url, widths = [160, 320, 480, 640]) {
  if (typeof url !== "string" || !url.startsWith("https://")) return null;
  const clean = [...new Set(widths)]
    .filter((w) => Number.isFinite(w) && w > 0)
    .sort((a, b) => a - b);
  if (!clean.length) return null;
  if (MZSTATIC.test(url))
    return clean.map((w) =>
      `${url.replace(MZSTATIC, `/${w}x${w}bb.$1`)} ${w}w`).join(", ");
  if (url.includes("upload.wikimedia.org") && WIKIMEDIA_THUMB.test(url))
    return clean.map((w) =>
      `${url.replace(WIKIMEDIA_THUMB, `/${w}px-$2`)} ${w}w`).join(", ");
  const yt = url.match(YT_THUMB);
  if (yt)
    return `${yt[1]}mqdefault.jpg 320w, ${yt[1]}hqdefault.jpg 480w, ` +
      `${yt[1]}sddefault.jpg 640w`;
  return null;
}
