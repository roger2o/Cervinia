import { useState, useEffect, useCallback, useRef } from 'react';

export interface GeoPosition {
  lat: number;
  lon: number;
  altitude: number | null;
  accuracy: number;
  timestamp: number;
  /** Phone-reported (Doppler) speed in m/s, when available. Less sensitive to multipath than position-derived speed. */
  speed?: number | null;
}

type FixListener = (pos: GeoPosition) => void;

export function useGeolocation() {
  const [position, setPosition] = useState<GeoPosition | null>(null);
  const [watching, setWatching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Every fix goes to listeners immediately (none can be lost to React batching);
  // the `position` state, which re-renders the whole app, can be paused.
  const listenersRef = useRef(new Set<FixListener>());
  const publishPausedRef = useRef(false);
  const latestRef = useRef<GeoPosition | null>(null);

  const subscribe = useCallback((listener: FixListener) => {
    listenersRef.current.add(listener);
    return () => { listenersRef.current.delete(listener); };
  }, []);

  /** While paused (pocket mode) fixes still reach listeners but the UI is not re-rendered. */
  const setPublishPaused = useCallback((paused: boolean) => {
    publishPausedRef.current = paused;
    if (!paused && latestRef.current) setPosition(latestRef.current);
  }, []);

  const startWatching = useCallback(() => {
    if (!navigator.geolocation) {
      setError('Geolocation is not supported by your browser');
      return;
    }
    setWatching(true);
    setError(null);
  }, []);

  const stopWatching = useCallback(() => {
    setWatching(false);
  }, []);

  const toggle = useCallback(() => {
    if (watching) {
      stopWatching();
    } else {
      startWatching();
    }
  }, [watching, startWatching, stopWatching]);

  useEffect(() => {
    if (!watching || !navigator.geolocation) return;

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const next: GeoPosition = {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          altitude: pos.coords.altitude,
          accuracy: pos.coords.accuracy,
          timestamp: pos.timestamp,
          speed: pos.coords.speed,
        };
        latestRef.current = next;
        listenersRef.current.forEach((l) => l(next));
        if (!publishPausedRef.current) setPosition(next);
        setError(null);
      },
      (err) => {
        setError(err.message);
      },
      {
        enableHighAccuracy: true,
        maximumAge: 5000,
        timeout: 15000,
      },
    );

    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [watching]);

  return { position, watching, error, toggle, startWatching, stopWatching, subscribe, setPublishPaused };
}
