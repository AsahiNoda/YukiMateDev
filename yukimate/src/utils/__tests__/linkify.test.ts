import { splitLinks, toOpenableUrl } from '../linkify';

const links = (text: string) => splitLinks(text).filter((s) => s.type === 'link').map((s) => (s as any).url);

describe('splitLinks', () => {
  it('finds http and https URLs', () => {
    expect(links('see https://example.com/a?b=1 and http://foo.jp')).toEqual([
      'https://example.com/a?b=1',
      'http://foo.jp',
    ]);
  });

  it('stops at Japanese text and trims punctuation', () => {
    expect(links('ここ→https://slope.link/x。よろしく')).toEqual(['https://slope.link/x']);
    expect(links('Check https://example.com.')).toEqual(['https://example.com']);
    expect(links('(https://example.com/path)')).toEqual(['https://example.com/path']);
    expect(links('https://en.wikipedia.org/wiki/Foo_(bar)')).toEqual(['https://en.wikipedia.org/wiki/Foo_(bar)']);
  });

  it('adds https to www links', () => {
    expect(links('www.example.com を見て')).toEqual(['https://www.example.com']);
    expect(toOpenableUrl('www.a.com')).toBe('https://www.a.com');
  });

  it('keeps the surrounding text intact', () => {
    const text = 'a https://x.com b';
    expect(splitLinks(text).map((s) => s.text).join('')).toBe(text);
  });

  it('ignores bare prefixes and plain text', () => {
    expect(links('https:// だけ')).toEqual([]);
    expect(links('リンクなし')).toEqual([]);
  });
});
