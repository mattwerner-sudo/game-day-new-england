/**
 * SIDEARM sites expose a real, consistent school logo at a fixed relative path off the site's
 * own domain - confirmed directly against 6 real schools (Amherst, Bates, Hamilton, Holy Cross,
 * MIT, Providence/JWU), not assumed from one example. The path 302-redirects through SIDEARM's
 * own image CDN (images.sidearmdev.com) to a real webp (confirmed via a header check following
 * the redirect) - a plain `<img src>` follows that transparently, no special handling needed.
 */
const SIDEARM_LOGO_PATH = "/images/logos/site/site.png";

/**
 * Presto has no equivalent universal path, and on 2026-12-30 every Presto school site in the
 * `schools` table refused automated requests (403; Vermont State-Johnson's also 403), so none of
 * their logos can be verified at the source. That block is deliberately not worked around.
 * Each entry below is instead the same school's athletics mark as published openly elsewhere:
 * its conference's site, the school's own .edu site (Elms), or the opponent listing on another
 * school's athletics site. Every URL was fetched, confirmed to be a real image, and checked by eye.
 *
 * These are third-party copies, so they can lag behind a rebrand or move without notice -
 * SchoolLogo.tsx hides an image that fails to load. Keys must match `schools.name` exactly.
 */
const PRESTO_SCHOOL_LOGOS: Record<string, string> = {
  "Albertus Magnus College":
    "https://westconnathletics.com/images/2026/4/15/Albertus-Falcon-Shield-2-FC-ReversedAlbertus.png",
  "Bridgewater State University":
    "https://cnesports.org/images/logos/BSU.png",
  "Central Connecticut State University":
    "https://necsports.com/images/logos/Central-Connecticut-State.png",
  "Curry College":
    "https://cnesports.org/images/logos/cc%20ahtletics_updated%20July_2020.png",
  "Elms College":
    "https://www.elms.edu/wp-content/uploads/2022/12/blazer-ec-logo.png",
  "Endicott College":
    "https://cnesports.org/images/logos/g8.png",
  "Fitchburg State University":
    "https://littleeast.com/images/logos/Fitchburg-State.png",
  "Framingham State University":
    "https://athletics.wesleyan.edu/images/logos/Framingham_State.png",
  "Lasell University":
    "https://brandeisjudges.com/images/logos/Lasell-Lasers.png",
  "Lesley University":
    "https://nacathletics.com/images/logos/Lesley-University.png",
  "Massachusetts College of Liberal Arts":
    "https://fpuravens.com/images/logos/MILA-Logo.png",
  "Mitchell College":
    "https://gomonks.com/images/logos/SDS_Mitchell_Pri1_WhiteBg.png",
  "Mount Holyoke College":
    "https://newmacsports.com/images/2025/10/8/mhc_lyons_full_color_mascot_d_rgb.png",
  "Regis College":
    "https://goecsaints.com/images/logos/Regis_College.png",
  "Salem State University":
    "https://rivierathletics.com/images/logos/r9.png",
  "Suffolk University":
    "https://cnesports.org/images/logos/Suffolk-Rams.png",
  "University of Saint Joseph":
    "https://rivierathletics.com/images/logos/Blue_Jay_Logo-Head__Head_4C.png",
  "Vermont State University-Johnson":
    "https://nacathletics.com/images/logos/JOHNSON-BADGERS.png",
  "Wentworth Institute of Technology":
    "https://cnesports.org/images/logos/Westworth.png",
  "Worcester State University":
    "https://athletics.gordon.edu/images/logos/Worcester-State.png",
};

/**
 * Resolves a school to its logo url, or null if it isn't one this codebase has verified. `null`
 * is always safe/expected here - not every school resolves, and the caller (SchoolLogo.tsx)
 * already treats "no url" the same as "url that failed to load."
 */
export function getSchoolLogoUrl(
  schoolName: string | null,
  websiteUrl: string,
  cmsPlatform: string
): string | null {
  if (cmsPlatform === "sidearm") {
    try {
      return `${new URL(websiteUrl).origin}${SIDEARM_LOGO_PATH}`;
    } catch {
      return null;
    }
  }
  if (cmsPlatform === "presto" && schoolName) {
    return PRESTO_SCHOOL_LOGOS[schoolName] ?? null;
  }
  return null;
}
