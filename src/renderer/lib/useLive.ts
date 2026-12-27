import { useEffect, useMemo, useState } from "react";
import type { ChannelName, ChannelParams, ChannelValue } from "../../shared/ipc";
import { watch } from "./ipc";

export interface LiveState<V> {
  value: V | undefined;
  loading: boolean;
  failed: boolean;
}

export function useLive<K extends ChannelName>(
  channel: K,
  ...params: ChannelParams<K>
): LiveState<ChannelValue<K>> {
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
          value: prev.watchKey === watchKey ? prev.value : undefined,
          failed: true,
        }));
      }
    });
    return () => {
      liveWatch.stop();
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
