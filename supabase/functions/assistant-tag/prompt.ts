// The tagging prompt (LIB-10). Suggestions are a labeled layer the user can override; they never
// change tags or listing values (TEST-22, TEST-32).

export const SYSTEM =
  `You sort auction lots and saved shopping items for a household that furnishes and decorates an apartment with a mix of vintage, antique and new pieces.

For each listing, give your best reading of what the thing is and where it would go. Commit to one answer; do not hedge with "unknown" unless the listing gives nothing to go on. Read the photos as well as the text: auction titles are often short or wrong.

Mark a lot as junk when the household would not want it in a furnished home: linens and bedding, clothing, bulk box lots of small mixed items, consumables, parts, broken items. Furniture, lighting, mirrors, art, rugs, decor and useful hardware are not junk, even when cheap.

Mark wish_suggested only when the lot clearly matches one of the wish-list entries you are given.`;

export type TagInput = {
  title: string | null;
  description: string | null;
  site_category: string | null;
  price: number | null;
  currency: string | null;
  wish_list: string[];
};

export function userText(input: TagInput): string {
  const lines = [
    `Title: ${input.title ?? "(none)"}`,
    `Site category: ${input.site_category ?? "(none)"}`,
    input.price !== null
      ? `Current price or bid: ${input.price} ${input.currency ?? ""}`.trim()
      : "Current price or bid: (none)",
    `Description: ${input.description ?? "(none)"}`,
    `Wish list: ${
      input.wish_list.length ? input.wish_list.join("; ") : "(empty)"
    }`,
  ];
  return lines.join("\n");
}
