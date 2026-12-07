-- ============================================================
-- ゲレンデの投稿（feed_posts）を物理削除せず、ソフトデリートにする
-- ------------------------------------------------------------
-- 目的：投稿を消しても行は残し、過去の投稿数・雪質の記録などをスタッツとして使えるようにする。
--
-- 1. feed_posts.deleted_at を追加（NULL＝表示中、時刻あり＝削除済み）
-- 2. アプリからの削除は soft_delete_feed_post(p_post) で deleted_at を入れる（本人の投稿だけ）
-- 3. 閲覧のポリシーを「削除済みは見えない」に変える。
--    → ホーム・ゲレンデページ・プロフィールなど、アプリのどの一覧からも消える（古いバージョンのアプリも同じ）。
--    → admin スキーマのビュー（運営用・テーブルの所有者の権限で動く）からは削除済みも見える。
-- 4. 古いバージョンのアプリが直接 DELETE しても、行は消さずに deleted_at を入れる（トリガー）。
--    アカウント削除（auth.users からの ON DELETE CASCADE）は今までどおり行ごと消える。
--
-- 再実行しても安全なように IF NOT EXISTS / DROP ... IF EXISTS / CREATE OR REPLACE で書いている。
-- ============================================================

-- ---------- 1. 列 ----------
ALTER TABLE public.feed_posts ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

-- 一覧はほぼ「削除されていないもの」なので、部分インデックスにする
CREATE INDEX IF NOT EXISTS idx_feed_posts_resort_created_live
  ON public.feed_posts (resort_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_feed_posts_user_created_live
  ON public.feed_posts (user_id, created_at DESC) WHERE deleted_at IS NULL;

-- ---------- 2. 削除（ソフトデリート） ----------
CREATE OR REPLACE FUNCTION public.soft_delete_feed_post(p_post uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not signed in';
  END IF;
  UPDATE public.feed_posts
     SET deleted_at = now()
   WHERE id = p_post
     AND user_id = auth.uid()
     AND deleted_at IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count > 0;
END $$;
REVOKE ALL ON FUNCTION public.soft_delete_feed_post(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.soft_delete_feed_post(uuid) TO authenticated, service_role;

-- ---------- 3. 閲覧：削除済みは見えない ----------
-- 今ある「誰でも閲覧可」のポリシー（2つ重なっている）を1つにまとめ、削除済みを除く
DROP POLICY IF EXISTS "Allow public read access on feed_posts" ON public.feed_posts;
DROP POLICY IF EXISTS "Anyone can view posts" ON public.feed_posts;
DROP POLICY IF EXISTS feed_posts_select_live ON public.feed_posts;
CREATE POLICY feed_posts_select_live ON public.feed_posts
  FOR SELECT USING (deleted_at IS NULL);

-- アプリから deleted_at を直接書き換えて「消したものを戻す・他人の投稿を消す」ことはさせない
-- （本人の UPDATE ポリシーは残すが、deleted_at だけは元の値に戻す。消すのは関数から）
CREATE OR REPLACE FUNCTION public.feed_posts_before_update()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'authenticated' THEN
    NEW.deleted_at := OLD.deleted_at;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS feed_posts_before_update ON public.feed_posts;
CREATE TRIGGER feed_posts_before_update BEFORE UPDATE ON public.feed_posts
  FOR EACH ROW EXECUTE FUNCTION public.feed_posts_before_update();

-- ---------- 4. 直接の DELETE もソフトデリートにする ----------
-- アプリ（authenticated）からの DELETE だけを置き換える。
-- アカウント削除の CASCADE や運営（service_role / postgres）の削除は、今までどおり行を消す。
-- （SECURITY DEFINER にしない：current_user でアプリからの操作かを見分けるため。
--   消せる行は DELETE のポリシーで本人の投稿に絞られている。印を付けるのは soft_delete_feed_post に任せる）
CREATE OR REPLACE FUNCTION public.feed_posts_before_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user = 'authenticated' THEN
    PERFORM public.soft_delete_feed_post(OLD.id);
    RETURN NULL; -- 行は消さない
  END IF;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS feed_posts_before_delete ON public.feed_posts;
CREATE TRIGGER feed_posts_before_delete BEFORE DELETE ON public.feed_posts
  FOR EACH ROW EXECUTE FUNCTION public.feed_posts_before_delete();

-- ---------- 確認用（運営）：投稿数のスタッツは削除済みも含めて数えられる ----------
-- 例：SELECT count(*) FILTER (WHERE deleted_at IS NULL) AS live, count(*) AS all_time FROM public.feed_posts;
