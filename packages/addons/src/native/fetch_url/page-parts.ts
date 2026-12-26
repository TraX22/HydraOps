// Which parts of a page are the site's own frame, and what is lost by leaving them out.
//
// A page's <nav>, <header> and <footer> are mostly the site's menu, its banner and its legal
// lines: noise for a reader, and often most of the text. But the same three elements are also
// used inside the content, where a <header> holds the title, the author and the date of an
// article, and a <nav> its table of contents or the link to the next page. So those outside
// the content (<main>, <article>) are taken away, and inside it only one that is a long list
// of links; the page's title is never lost with them, and the caller is told how much of a menu went, since on an index page the menu is
// what the reader came for.

const FRAME = "nav, header, footer";
const CONTENT = "main, article, [role='main']";

const textOf = ($: any, el: any): string => $(el).text().replace(/\s+/g, " ").trim();

/** A block that is links and little else: a menu, a list of languages, a row of tags. */
function isLinkList($: any, el: any): boolean {
  const anchors = $(el).find("a[href]");
  if (anchors.length < 20) return false;
  const inLinks = anchors.toArray().reduce((n: number, a: any) => n + textOf($, a).length, 0);
  return inLinks > 0.8 * textOf($, el).length;
}

export interface PageParts {
  /** The page's heading when it sat in a part that was taken away and the page's <title> does not say it; else null. */
  title: string | null;
  /** The menu that was taken away: its links and the length of its text. */
  menu: { links: number; chars: number };
  /** The length of the text that stays. */
  kept: number;
}

/**
 * Takes the site's frame out of a loaded page, in place. With `navigation` nothing of the frame
 * is taken: the page is wanted with its menu.
 */
export function dropSiteFrame($: any, options: { navigation?: boolean } = {}): PageParts {
  const menu = { links: 0, chars: 0 };
  let title: string | null = null;
  if (!options.navigation) {
    const frame = $(FRAME)
      .toArray()
      .filter((el: any) => $(el).parents(FRAME).length === 0)
      // One that wraps the content is a page built oddly, not a menu: taking it would take everything.
      .filter((el: any) => $(el).find(CONTENT).length === 0)
      // Inside the content it stays, unless it is a list of links like any menu.
      .filter((el: any) => $(el).closest(CONTENT).length === 0 || isLinkList($, el));
    const firstTitle = $("h1").first();
    for (const el of frame) {
      const name = String(el.tagName ?? el.name ?? "").toLowerCase();
      if (name !== "footer") {
        menu.links += $(el).find("a[href]").length;
        menu.chars += textOf($, el).length;
      }
      if (firstTitle.length && (el === firstTitle[0] || $(el).find(firstTitle).length)) title = textOf($, firstTitle) || null;
      $(el).remove();
    }
  }
  // The page's <title> is read with the rest: a heading it already says is not put back twice.
  if (title && textOf($, $("head title").first()).toLowerCase().includes(title.toLowerCase())) title = null;
  return { title, menu, kept: textOf($, $("body").length ? $("body") : $.root()).length };
}

/** Whether the menu that went was most of the page: an index, where the links are the content. */
export function menuWasThePage(parts: PageParts): boolean {
  return parts.menu.links >= 30 && parts.menu.chars > 2 * parts.kept;
}

export function menuNotice(parts: PageParts): string {
  return (
    `\n\n[Note: this page's navigation menu (${parts.menu.links} links) was left out. ` +
    `If the list of pages it links to is what you need, call fetch_url again with navigation: true.]`
  );
}
