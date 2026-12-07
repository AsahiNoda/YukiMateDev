import { RequireAuth } from '@/components/auth/RequireAuth';
import CreateChannelScreen from '@/screens/channels/CreateChannelScreen';

/** チャンネルの編集（オーナーだけ）。作成と同じ画面を channelId 付きで開く */
export default function EditChannel() {
  return (
    <RequireAuth>
      <CreateChannelScreen />
    </RequireAuth>
  );
}
