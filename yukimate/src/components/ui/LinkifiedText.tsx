import { splitLinks } from '@/utils/linkify';
import * as WebBrowser from 'expo-web-browser';
import React, { useMemo } from 'react';
import { Linking, Text, type StyleProp, type TextProps, type TextStyle } from 'react-native';

type Props = Omit<TextProps, 'children'> & {
  children: string;
  /** リンク部分の見た目（色・下線）。指定しないときは下線だけ付ける */
  linkStyle?: StyleProp<TextStyle>;
};

/** URL をアプリ内ブラウザで開く（開けなければ外のブラウザ） */
export async function openLink(url: string) {
  try {
    await WebBrowser.openBrowserAsync(url, {
      presentationStyle: WebBrowser.WebBrowserPresentationStyle.AUTOMATIC,
    });
  } catch {
    Linking.openURL(url).catch(() => {});
  }
}

/**
 * 文章の中の URL を押せるリンクにして表示する（チャット・チャンネルの投稿・チャンネルの説明）。
 * リンクの長押しは外側（投稿メニュー）に任せるため、リンクには onPress だけを付ける。
 */
export function LinkifiedText({ children, linkStyle, ...rest }: Props) {
  const segments = useMemo(() => splitLinks(children), [children]);
  if (!segments.some((s) => s.type === 'link')) return <Text {...rest}>{children}</Text>;
  return (
    <Text {...rest}>
      {segments.map((segment, i) =>
        segment.type === 'link' ? (
          <Text
            key={i}
            style={[{ textDecorationLine: 'underline' }, linkStyle]}
            onPress={() => openLink(segment.url)}
            accessibilityRole="link"
            suppressHighlighting={false}
          >
            {segment.text}
          </Text>
        ) : (
          <Text key={i}>{segment.text}</Text>
        )
      )}
    </Text>
  );
}
