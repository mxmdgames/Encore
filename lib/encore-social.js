// Encore own-account social links: single source of truth.
// TikTok intentionally absent until signup is verified; never link
// a guessed handle. Instagram @encoreroo exists (appeal review
// pending Dec 21, 2026, profile may be hidden until cleared).
export const SOCIAL_LINKS = [
  { id: "instagram", label: "Instagram", handle: "@encoreroo",
    href: "https://www.instagram.com/encoreroo/" },
  { id: "facebook", label: "Facebook", handle: "Encore on Facebook",
    href: "https://www.facebook.com/profile.php?id=61597863212354" },
  { id: "youtube", label: "YouTube", handle: "@encoreroo",
    href: "https://www.youtube.com/@encoreroo" },
];
export const SOCIAL_SAME_AS = SOCIAL_LINKS.map((l) => l.href);
export const SOCIAL_ORG_JSONLD = {
  "@type": "Organization", name: "Encore",
  url: "https://encoreroo.com/", logo: "https://encoreroo.com/icon-512.png",
  slogan: "Music by the people for the people", sameAs: SOCIAL_SAME_AS,
};
