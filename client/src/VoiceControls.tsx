import { useEffect, useRef, useState } from "react";
import { Mic, Square, Volume2, X, FileAudio, Check } from "lucide-react";

export function VoiceControls({
  workspace,
  csrf,
  enabled,
  turnId,
  onTranscript,
  onError,
}: {
  workspace: string;
  csrf: string;
  enabled: boolean;
  turnId?: string;
  onTranscript: (text: string) => void;
  onError: (text: string) => void;
}) {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [blob, setBlob] = useState<Blob>();
  const [transcript, setTranscript] = useState("");
  const [working, setWorking] = useState(false);
  const [playing, setPlaying] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const deadline = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const clock = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const pending = useRef<{ id: string; controller: AbortController } | null>(
    null,
  );
  const playback = useRef<HTMLAudioElement | null>(null);
  const audioUrl = useRef<string | null>(null);
  const generation = useRef(0);
  const mounted = useRef(true);
  function stopAudio() {
    generation.current++;
    playback.current?.pause();
    playback.current = null;
    if (audioUrl.current) URL.revokeObjectURL(audioUrl.current);
    audioUrl.current = null;
    if (mounted.current) {
      setPlaying(false);
      setWorking(false);
    }
    const task = pending.current;
    pending.current = null;
    if (task) {
      task.controller.abort();
      void fetch(`/api/voice/${task.id}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-jarvis-csrf": csrf },
        body: JSON.stringify({ workspaceId: workspace }),
      }).catch(() => {});
    }
  }
  function stopRecording() {
    clearTimeout(deadline.current);
    clearInterval(clock.current);
    if (recorder.current?.state === "recording") recorder.current.stop();
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    if (mounted.current) setRecording(false);
  }
  useEffect(
    () => () => {
      mounted.current = false;
      stopAudio();
      stopRecording();
    },
    [],
  );
  useEffect(() => {
    if (!blob) return;
    const timer = setTimeout(() => {
      setBlob(undefined);
      setTranscript("");
      stopAudio();
    }, 600000);
    return () => clearTimeout(timer);
  }, [blob]);
  useEffect(() => {
    stopAudio();
  }, [turnId]);
  async function record() {
    if (!enabled) return;
    stopAudio();
    setBlob(undefined);
    setTranscript("");
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
        throw new Error(
          "Recording requires a supported browser over HTTPS or localhost",
        );
      const token = generation.current;
      const media = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current || token !== generation.current) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      stream.current = media;
      const mime = [
        "audio/webm;codecs=opus",
        "audio/mp4",
        "audio/ogg;codecs=opus",
      ].find((format) => MediaRecorder.isTypeSupported(format));
      if (!mime) throw new Error("No supported recording format");
      const capture = new MediaRecorder(media, {
        mimeType: mime,
        audioBitsPerSecond: 64000,
      });
      recorder.current = capture;
      const chunks: Blob[] = [];
      let bytes = 0;
      let exceeded = false;
      capture.ondataavailable = (event) => {
        bytes += event.data.size;
        if (bytes > 10 * 1024 * 1024) {
          exceeded = true;
          stopRecording();
          onError("Recording exceeds 10 MiB");
        } else chunks.push(event.data);
      };
      capture.onstop = () => {
        media.getTracks().forEach((track) => track.stop());
        if (mounted.current && token === generation.current && !exceeded)
          setBlob(new Blob(chunks, { type: mime }));
      };
      capture.start(250);
      setRecording(true);
      setSeconds(0);
      const started = Date.now();
      clock.current = setInterval(
        () =>
          setSeconds(Math.min(60, Math.floor((Date.now() - started) / 1000))),
        250,
      );
      deadline.current = setTimeout(stopRecording, 59500);
    } catch (failure) {
      stopRecording();
      onError((failure as Error).message);
    }
  }
  async function transcribe() {
    if (!blob) return;
    stopAudio();
    const token = generation.current;
    const task = { id: crypto.randomUUID(), controller: new AbortController() };
    pending.current = task;
    setWorking(true);
    try {
      const form = new FormData();
      form.set("recording", blob, "recording");
      const response = await fetch(
        `/api/voice/${task.id}/transcribe?workspaceId=${workspace}`,
        {
          method: "POST",
          headers: { "x-jarvis-csrf": csrf },
          body: form,
          signal: task.controller.signal,
        },
      );
      const value = await response.json();
      if (!response.ok) throw new Error(value.error ?? "Transcription failed");
      if (mounted.current && generation.current === token)
        setTranscript(value.text);
    } catch (failure) {
      if (!task.controller.signal.aborted) onError((failure as Error).message);
    } finally {
      if (pending.current === task) {
        pending.current = null;
        setWorking(false);
      }
    }
  }
  async function speak() {
    if (!turnId) return;
    stopAudio();
    const token = generation.current;
    const task = { id: crypto.randomUUID(), controller: new AbortController() };
    pending.current = task;
    setWorking(true);
    try {
      const response = await fetch(`/api/voice/${task.id}/speak`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-jarvis-csrf": csrf },
        body: JSON.stringify({ workspaceId: workspace, turnId }),
        signal: task.controller.signal,
      });
      if (!response.ok)
        throw new Error((await response.json()).error ?? "Speech failed");
      const audio = await response.blob();
      if (!mounted.current || token !== generation.current) return;
      audioUrl.current = URL.createObjectURL(audio);
      const player = new Audio(audioUrl.current);
      playback.current = player;
      player.onended = () => stopAudio();
      player.onerror = () => {
        stopAudio();
        onError("Browser could not play the audio");
      };
      await player.play();
      if (
        !mounted.current ||
        token !== generation.current ||
        playback.current !== player
      ) {
        player.pause();
        return;
      }
      setPlaying(true);
    } catch (failure) {
      if (!task.controller.signal.aborted) onError((failure as Error).message);
    } finally {
      if (pending.current === task) {
        pending.current = null;
        setWorking(false);
      }
    }
  }
  return (
    <section className="voice-controls" aria-label="Voice notes">
      <div className="voice-toolbar">
        <button
          type="button"
          className="icon-button"
          title={
            recording
              ? "Finish recording"
              : enabled
                ? "Record voice note"
                : "Voice provider not configured"
          }
          aria-label={recording ? "Finish recording" : "Record voice note"}
          disabled={!enabled || working}
          onClick={() => (recording ? stopRecording() : void record())}
        >
          {recording ? <Square size={17} /> : <Mic size={17} />}
        </button>
        {recording && <output>{seconds} / 60 s</output>}
        <button
          type="button"
          className="icon-button"
          title="Speak latest reply"
          aria-label="Speak latest reply"
          disabled={!enabled || !turnId || working || recording}
          onClick={() => void speak()}
        >
          <Volume2 size={17} />
        </button>
        {(working || playing) && (
          <button
            type="button"
            className="icon-button"
            title="Cancel audio"
            aria-label="Cancel audio"
            onClick={stopAudio}
          >
            <Square size={17} />
          </button>
        )}
        {working && <span role="status">Processing audio</span>}
      </div>
      {blob && !recording && (
        <div className="voice-review">
          <div className="actions">
            <span>{Math.ceil(blob.size / 1024)} KiB</span>
            <button
              type="button"
              disabled={working}
              onClick={() => void transcribe()}
            >
              <FileAudio size={16} />
              Transcribe
            </button>
            <button
              type="button"
              aria-label="Discard recording"
              title="Discard recording"
              onClick={() => {
                stopAudio();
                setBlob(undefined);
                setTranscript("");
              }}
            >
              <X size={16} />
            </button>
          </div>
          {transcript && (
            <>
              <label>
                Transcript
                <textarea
                  value={transcript}
                  maxLength={8000}
                  onChange={(event) => setTranscript(event.target.value)}
                />
              </label>
              <button
                type="button"
                onClick={() => {
                  onTranscript(transcript);
                  setBlob(undefined);
                  setTranscript("");
                }}
              >
                <Check size={16} />
                Use transcript
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
