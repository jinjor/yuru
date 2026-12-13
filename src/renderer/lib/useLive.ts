import { useEffect, useState } from "react";
import type { TopicName, TopicParams, TopicValue } from "../../shared/ipc";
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
export function useLive<K extends TopicName>(
  topic: K,
  ...params: TopicParams<K>
): LiveState<TopicValue<K>> {
  const [state, setState] = useState<LiveState<TopicValue<K>>>({
    value: undefined,
    loading: true,
    failed: false,
  });
  const paramsKey = JSON.stringify(params);
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    setState((prev) =>
      prev.loading && !prev.failed ? prev : { ...prev, loading: true, failed: false },
    );
    const liveWatch = watch(topic, JSON.parse(paramsKey) as TopicParams<K>, (event) => {
      if (event.kind === "value") {
        setState({ value: event.value, loading: false, failed: false });
      } else {
        setState((prev) => ({
          // 今回の購読でまだ 1 度も値が届いていないなら、前の params の値を残さない。
          value: prev.loading ? undefined : prev.value,
          loading: false,
          failed: true,
        }));
      }
    });
    return () => {
      liveWatch.stop();
    };
  }, [topic, paramsKey]);
  return state;
}
