import { useEffect, useMemo, useState } from "react";
import type { ChannelName, ChannelParams, ChannelValue } from "../../shared/ipc";
import { watch } from "./ipc";

export interface LiveState<V> {
  // 最後に届いた値。購読し直しても (params が変わった、隠れていた画面に戻った)、次の値が
  // 届くまでは前の値のまま。
  value: V | undefined;
  // 今の購読の最初の結果 (値または失敗) が、まだ届いていない。
  loading: boolean;
  // 最新の読み込みに失敗した。
  failed: boolean;
}

// main が持つ値を購読する。params は JSON にしても変わらない値にする。
export function useLive<K extends ChannelName>(
  channel: K,
  ...params: ChannelParams<K>
): LiveState<ChannelValue<K>> {
  // 最後に結果を受け取った購読の記録。watchKey が今の購読と一致しない間は loading とみなす。
  const [received, setReceived] = useState<{
    watchKey: string | null;
    value: ChannelValue<K> | undefined;
    failed: boolean;
  }>({ watchKey: null, value: undefined, failed: false });
  const paramsKey = JSON.stringify(params);
  const watchKey = JSON.stringify([channel, paramsKey]);

  useEffect(() => {
    const liveWatch = watch(channel, JSON.parse(paramsKey) as ChannelParams<K>, (event) => {
      if (event.kind === "value") {
        setReceived({ watchKey, value: event.value, failed: false });
      } else {
        setReceived((prev) => ({
          watchKey,
          // 今回の購読でまだ 1 度も値が届いていないなら、前の購読の値を残さない。
          value: prev.watchKey === watchKey ? prev.value : undefined,
          failed: true,
        }));
      }
    });
    return () => {
      liveWatch.stop();
      // 購読が止まった (Activity で隠れた等) 時点で未受信に戻し、再表示時は loading から始める。
      setReceived((prev) => (prev.watchKey === null ? prev : { ...prev, watchKey: null }));
    };
  }, [channel, paramsKey, watchKey]);

  const loading = received.watchKey !== watchKey;
  const failed = loading ? false : received.failed;
  return useMemo(
    () => ({ value: received.value, loading, failed }),
    [received.value, loading, failed],
  );
}

// TODO: on/off のタイミングでバグが入りやすいため撤廃する（条件分岐するコンポーネントへ分けて useLive を使う）。
// enabled の間だけ購読する。購読が止まっている間や読み込み中は前の値を残さず、
// 再開時は loading から始める。
export function useLiveWhile<K extends ChannelName>(
  enabled: boolean,
  channel: K,
  ...params: ChannelParams<K>
): LiveState<ChannelValue<K>> {
  const [received, setReceived] = useState<{
    watchKey: string;
    state: LiveState<ChannelValue<K>>;
  } | null>(null);
  const paramsKey = JSON.stringify(params);
  const watchKey = enabled ? JSON.stringify([channel, paramsKey]) : null;

  useEffect(() => {
    if (watchKey === null) {
      return;
    }
    const liveWatch = watch(channel, JSON.parse(paramsKey) as ChannelParams<K>, (event) => {
      if (event.kind === "value") {
        setReceived({ watchKey, state: { value: event.value, loading: false, failed: false } });
      } else {
        setReceived({ watchKey, state: { value: undefined, loading: false, failed: true } });
      }
    });
    return () => {
      liveWatch.stop();
      setReceived(null);
    };
  }, [channel, paramsKey, watchKey]);

  const current = received !== null && received.watchKey === watchKey ? received.state : null;
  return useMemo(() => current ?? { value: undefined, loading: true, failed: false }, [current]);
}
