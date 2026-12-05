import { useEffect, useRef, useState } from 'react';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function useSpeechInput(options: {
  getCurrentText: () => string;
  onTextChange: (next: string) => void;
  onTip: (msg: string) => void;
}) {
  const { getCurrentText, onTextChange, onTip } = options;
  const [isRecording, setIsRecording] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const voiceBaseRef = useRef('');

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
      recognitionRef.current = null;
    };
  }, []);

  const stopVoice = () => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    setIsRecording(false);
  };

  const toggleVoice = () => {
    if (isRecording) {
      stopVoice();
      return;
    }
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      onTip('当前浏览器暂不支持语音输入，建议使用 Chrome、Edge 或 Safari');
      return;
    }

    try {
      const rec = new Ctor();
      rec.lang = 'zh-CN';
      rec.continuous = true;
      rec.interimResults = true;
      voiceBaseRef.current = getCurrentText();
      let committed = '';

      rec.onresult = (ev) => {
        let interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
          const res = ev.results[i];
          const text = res[0]?.transcript ?? '';
          if (res.isFinal) committed += text;
          else interim += text;
        }
        const prefix = voiceBaseRef.current.trimEnd();
        const spoken = `${committed}${interim}`.trim();
        onTextChange(prefix && spoken ? `${prefix} ${spoken}` : prefix || spoken);
      };

      rec.onerror = (ev) => {
        if (ev.error === 'not-allowed') {
          onTip('未获得麦克风权限，请在浏览器地址栏允许麦克风访问');
        } else if (ev.error !== 'no-speech' && ev.error !== 'aborted') {
          onTip(`语音识别中断（${ev.error || '未知错误'}）`);
        }
        setIsRecording(false);
        recognitionRef.current = null;
      };

      rec.onend = () => {
        setIsRecording(false);
        recognitionRef.current = null;
      };

      recognitionRef.current = rec;
      rec.start();
      setIsRecording(true);
    } catch {
      onTip('无法启动麦克风语音输入');
      setIsRecording(false);
    }
  };

  return { isRecording, stopVoice, toggleVoice };
}
