import { SOURCE_LANGUAGE } from "./i18n/languages.ts";

/**
 * Pages of the project's website and docs site that the desktop app or the phone opens. The privacy policy is English
 * only: the site serves no translated copy, so a language's own address would not answer.
 */
export const PRIVACY_POLICY_PAGE = "https://getinfinitary.com/privacy/";
/** Where a person gets Infinitary for their computer, which the phone's first screen names. */
export const DOWNLOADS_PAGE = "https://getinfinitary.com/downloads/";
/**
 * Where a phone gets Infinitary, which the desktop's phone panel draws as its one code and `infinitary link --phone`
 * prints. The website sends an iPhone or iPad on to `APP_STORE_PAGE` and an Android phone to `GOOGLE_PLAY_PAGE`, and
 * shows both links to any other device. It is one code because two side by side are easy to scan the wrong one of. Every
 * version that draws this address keeps needing it to answer, so the page may change but never move.
 */
export const GET_APP_PAGE = "https://getinfinitary.com/mobile/";
/**
 * Infinitary for iPhone and iPad on the App Store, which About in the iPhone's Settings opens. The address names no
 * country, so Apple sends each visitor to their own country's store.
 */
export const APP_STORE_PAGE = "https://apps.apple.com/app/infinitary/id6838484382";
/**
 * Infinitary for Android phones on Google Play. The address names no country or language, so Google Play shows each
 * visitor their own.
 */
export const GOOGLE_PLAY_PAGE =
  "https://play.google.com/store/apps/details?id=com.getinfinitary.app";
/** Where a person writes for help, as the docs site's Get help page says. */
export const HELP_ADDRESS = "help@getinfinitary.com";
/** Where the docs site is published; its own pages and the app's links to them name it. */
export const DOCS_SITE = "https://docs.getinfinitary.com";
/**
 * A docs site page and one of its sections in the person's language. English keeps the bare address and every other
 * language lives under its tag in lowercase; a language the site has not shipped yet redirects to the English page.
 * The section is the English heading's id, which every translated page keeps as `{#id}`.
 */
export function docsPage(page: string, section: string, language: string): string {
  const segment = language === SOURCE_LANGUAGE ? "" : `${language.toLowerCase()}/`;
  return `${DOCS_SITE}/${segment}${page}/#${section}`;
}
