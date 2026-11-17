import { useEffect, useState } from "react";
import type { TopicName, TopicParams, TopicValue } from "../../shared/ipc";
import { watch } from "./ipc";

// main が持つ値を購読して返す。最初の値が届くまでは undefined。
export function useLive<K extends TopicName>(
  topic: K,
  ...params: TopicParams<K>
): TopicValue<K> | undefined {
  const [value, setValue] = useState<TopicValue<K> | undefined>(undefined);
  const paramsKey = JSON.stringify(params);
  useEffect(() => {
    return watch(topic, JSON.parse(paramsKey) as TopicParams<K>, setValue);
  }, [topic, paramsKey]);
  return value;
}
