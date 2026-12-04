import { useEffect, useState } from "react";
import { pdfSourceFingerprint } from "./nativeAnnotationSource";

export function usePdfSourceFingerprint(bytes: Uint8Array | null) {
  const [source, setSource] = useState<{ bytes: Uint8Array; fingerprint: string } | null>(null);
  useEffect(() => {
    let active = true;
    if (bytes)
      void pdfSourceFingerprint(bytes).then(fingerprint => {
        if (active) setSource({ bytes, fingerprint });
      });
    return () => {
      active = false;
    };
  }, [bytes]);
  return source?.bytes === bytes ? source.fingerprint : null;
}
