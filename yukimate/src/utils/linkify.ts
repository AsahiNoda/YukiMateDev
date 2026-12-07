/**
 * 文章の中の URL を見つけて、ふつうの文字と URL に分ける（チャット・チャンネルの投稿でリンクを押せるようにする）。
 * 対象：http:// https:// で始まるもの、www. で始まるもの。
 * 日本語の文に続けて書かれても、URL に使える文字（ASCII）が切れたところで止める。
 * 末尾の「.」「,」「)」などは文の句読点として URL に含めない（括弧は開きと閉じの数が合うときだけ含める）。
 */

export type TextSegment = { type: 'text'; text: string } | { type: 'link'; text: string; url: string };

const URL_PATTERN = /(?:https?:\/\/|www\.)[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi;
const TRAILING_PUNCTUATION = /[.,!?;:'"]$/;

function trimTrailing(candidate: string): string {
  let url = candidate;
  for (;;) {
    if (TRAILING_PUNCTUATION.test(url)) {
      url = url.slice(0, -1);
      continue;
    }
    if (url.endsWith(')')) {
      const opens = (url.match(/\(/g) ?? []).length;
      const closes = (url.match(/\)/g) ?? []).length;
      if (closes > opens) {
        url = url.slice(0, -1);
        continue;
      }
    }
    if (url.endsWith(']')) {
      const opens = (url.match(/\[/g) ?? []).length;
      const closes = (url.match(/\]/g) ?? []).length;
      if (closes > opens) {
        url = url.slice(0, -1);
        continue;
      }
    }
    return url;
  }
}

/** www. で始まるものは https:// を付けて開く */
export function toOpenableUrl(text: string): string {
  return /^https?:\/\//i.test(text) ? text : `https://${text}`;
}

export function splitLinks(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    const start = match.index ?? 0;
    const url = trimTrailing(match[0]);
    // 「https://」「www.」だけのもの、ドメインらしい形（a.b）でないものはリンクにしない
    const rest = url.replace(/^https?:\/\//i, '');
    if (!/[A-Za-z0-9]\.[A-Za-z]/.test(rest) && !/^(localhost|\d)/i.test(rest)) continue;
    if (start > last) segments.push({ type: 'text', text: text.slice(last, start) });
    segments.push({ type: 'link', text: url, url: toOpenableUrl(url) });
    last = start + url.length;
  }
  if (last < text.length) segments.push({ type: 'text', text: text.slice(last) });
  return segments;
}

export function hasLink(text: string | null | undefined): boolean {
  return !!text && splitLinks(text).some((s) => s.type === 'link');
}
