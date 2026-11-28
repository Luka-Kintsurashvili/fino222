import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";

// Browser-native speech-to-text (Web Speech API) — no backend, no extra API cost.
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function getRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  const w = window as unknown as Record<string, unknown>;
  return (w.SpeechRecognition || w.webkitSpeechRecognition || null) as (new () => SpeechRecognitionLike) | null;
}

// Recognition always runs in English — Chrome's Georgian speech-to-text was unreliable in
// testing — while Fino's system prompt always replies in Georgian regardless of input language.
// The raw transcript is still often garbled (mishears merchant names, amounts, phone numbers),
// so before handing it off we run it through clean-voice-transcript, which asks the model for
// its best guess at what was actually said rather than sending the raw ASR output straight in.
export function useVoiceInput(onFinalTranscript: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [supported, setSupported] = useState(true);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  useEffect(() => {
    setSupported(getRecognitionCtor() !== null);
  }, []);

  const stop = useCallback(() => {
    recognitionRef.current?.stop();
  }, []);

  const start = useCallback(() => {
    const Ctor = getRecognitionCtor();
    if (!Ctor) {
      setSupported(false);
      return;
    }
    const recognition = new Ctor();
    recognition.lang = "en-US";
    recognition.interimResults = false;
    recognition.continuous = false;

    recognition.onresult = (e) => {
      const last = e.results[e.results.length - 1];
      const raw = last?.isFinal ? last[0].transcript.trim() : "";
      if (!raw) return;

      setAnalyzing(true);
      supabase.functions
        .invoke<{ cleaned?: string }>("clean-voice-transcript", { body: { transcript: raw } })
        .then(({ data, error }) => {
          onFinalTranscript(error || !data?.cleaned ? raw : data.cleaned);
        })
        .catch(() => onFinalTranscript(raw))
        .finally(() => setAnalyzing(false));
    };
    recognition.onend = () => setListening(false);
    recognition.onerror = () => setListening(false);

    recognitionRef.current = recognition;
    setListening(true);
    recognition.start();
  }, [onFinalTranscript]);

  const toggle = useCallback(() => {
    if (listening) stop();
    else start();
  }, [listening, start, stop]);

  return { listening, analyzing, supported, toggle };
}
