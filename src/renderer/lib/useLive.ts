import { useEffect, useState } from "react";
import type { TopicName, TopicParams, TopicValue } from "../../shared/ipc";
import { watch } from "./ipc";

interface LiveState<V> {
  // 最後に届いた値。購読し直しても (params が変わった、隠れていた画面に戻った)、次の値が
  // 届くまでは前の値のまま。
  value: V | undefined;
  // 今の購読の最初の値が、まだ届いていない。
  loading: boolean;
}

// main が持つ値を購読する。params は JSON にしても変わらない値にする。
export function useLive<K extends TopicName>(
  topic: K,
  ...params: TopicParams<K>
): LiveState<TopicValue<K>> {
  const [state, setState] = useState<{ value: TopicValue<K> | undefined; loading: boolean }>({
    value: undefined,
    loading: true,
  });
  const paramsKey = JSON.stringify(params);
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    setState((prev) => (prev.loading ? prev : { ...prev, loading: true }));
    const liveWatch = watch(topic, JSON.parse(paramsKey) as TopicParams<K>, (value) => {
      setState({ value, loading: false });
    });
    return () => {
      liveWatch.stop();
    };
  }, [topic, paramsKey]);
  return state;
}
