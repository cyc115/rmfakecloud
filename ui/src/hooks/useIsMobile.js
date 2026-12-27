import { useEffect, useState } from "react";

// Matches Bootstrap's md breakpoint: below it the layout stacks into one column.
export const MOBILE_QUERY = "(max-width: 767.98px)";

export default function useIsMobile() {
  const [isMobile, setIsMobile] = useState(() => window.matchMedia(MOBILE_QUERY).matches);

  useEffect(() => {
    const mq = window.matchMedia(MOBILE_QUERY);
    const onChange = (e) => setIsMobile(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return isMobile;
}

// Phones and tablets read in the full-screen reader: a phone-width window, or a
// touch-first screen (coarse primary pointer) up to iPad Pro 13" landscape.
export const READER_QUERY = "(max-width: 767.98px), (pointer: coarse) and (max-width: 1366px)";

export function useTouchReader() {
  const [on, setOn] = useState(() => window.matchMedia(READER_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(READER_QUERY);
    const onChange = (e) => setOn(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return on;
}

// A phone, upright or on its side: it keeps the clean reader, with Write opening the phone editor.
// Everything bigger (Mac windows down to 600 px, iPads) reads and writes notebooks on one screen.
export const PHONE_QUERY = "(max-width: 599.98px), (pointer: coarse) and (max-height: 499.98px)";

export function useIsPhone() {
  const [on, setOn] = useState(() => window.matchMedia(PHONE_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(PHONE_QUERY);
    const onChange = (e) => setOn(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return on;
}
