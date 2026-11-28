import { useCallback, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";

// Real microphone capture (MediaRecorder) sent to transcribe-voice (OpenAI Whisper, with a
// vocabulary-hint prompt) instead of the browser's free built-in speech recognition, which had
// no way to be told about app-specific words like "lari" and regularly misheard them. The
// transcript then goes through clean-voice-transcript as a second pass for anything still off.
export function useVoiceInput(onFinalTranscript: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [supported] = useState(() => !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder));
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);

  const processRecording = useCallback(
    async (blob: Blob) => {
      setAnalyzing(true);
      try {
        const form = new FormData();
        form.append("audio", blob, "voice.webm");
        const { data: transcribed, error: transcribeError } = await supabase.functions.invoke<{ transcript?: string }>(
          "transcribe-voice",
          { body: form }
        );
        const raw = !transcribeError && transcribed?.transcript ? transcribed.transcript : "";
        if (!raw) return;

        const { data: cleaned, error: cleanError } = await supabase.functions.invoke<{ cleaned?: string }>("clean-voice-transcript", {
          body: { transcript: raw },
        });
        onFinalTranscript(!cleanError && cleaned?.cleaned ? cleaned.cleaned : raw);
      } finally {
        setAnalyzing(false);
      }
    },
    [onFinalTranscript]
  );

  const start = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];

      const recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = () => {
        streamRef.current?.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        chunksRef.current = [];
        if (blob.size > 0) void processRecording(blob);
      };

      recorderRef.current = recorder;
      recorder.start();
      setListening(true);
    } catch {
      setListening(false);
    }
  }, [processRecording]);

  const stop = useCallback(() => {
    recorderRef.current?.stop();
    setListening(false);
  }, []);

  const toggle = useCallback(() => {
    if (listening) stop();
    else void start();
  }, [listening, start, stop]);

  return { listening, analyzing, supported, toggle };
}
