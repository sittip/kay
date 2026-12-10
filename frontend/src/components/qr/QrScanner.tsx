// File: frontend/src/components/qr/QrScanner.tsx
// Scan dialog: camera (native BarcodeDetector where available, otherwise jsQR on video frames)
// plus a text box that also receives keyboard-wedge (USB / Bluetooth) scanners.
import { Camera, CameraOff, ScanLine } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert } from '@/components/ui/feedback';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';

interface DetectedBarcode {
  rawValue: string;
}
interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<DetectedBarcode[]>;
}
type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

type Decoder = (video: HTMLVideoElement, canvas: HTMLCanvasElement) => Promise<string | null>;

async function createDecoder(): Promise<Decoder> {
  const Native = (globalThis as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
  if (Native) {
    try {
      const detector = new Native({ formats: ['qr_code', 'ean_13', 'code_128'] });
      return async (video) => (await detector.detect(video))[0]?.rawValue ?? null;
    } catch {
      // Unsupported formats: fall through to jsQR.
    }
  }
  // Loaded only when needed (keeps the main bundle small).
  const { default: jsQR } = await import('jsqr');
  return async (video, canvas) => {
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h) return null;
    const scale = Math.min(1, 640 / Math.max(w, h));
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' })?.data ?? null;
  };
}

export function QrScannerDialog({
  open,
  onOpenChange,
  onResult,
  title,
  busy,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the scanned / typed text. */
  onResult: (text: string) => void;
  title?: string;
  busy?: boolean;
}) {
  const { t } = useI18n();
  const [manual, setManual] = useState('');
  const [camera, setCamera] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const resultRef = useRef(onResult);
  resultRef.current = onResult;

  useEffect(() => {
    if (!open) {
      setCamera(false);
      setManual('');
      setCameraError(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open || !camera) return;
    let stream: MediaStream | undefined;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(t('scan.cameraUnsupported'));
        setCamera(false);
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      } catch {
        setCameraError(t('scan.cameraDenied'));
        setCamera(false);
        return;
      }
      if (stopped || !videoRef.current) return stream.getTracks().forEach((tr) => tr.stop());
      videoRef.current.srcObject = stream;
      await videoRef.current.play().catch(() => undefined);
      const decode = await createDecoder();
      const tick = async () => {
        if (stopped || !videoRef.current || !canvasRef.current) return;
        const text = await decode(videoRef.current, canvasRef.current).catch(() => null);
        if (stopped) return;
        if (text) {
          setCamera(false);
          resultRef.current(text);
          return;
        }
        timer = setTimeout(() => void tick(), 200);
      };
      void tick();
    };
    void start();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, [open, camera, t]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={title ?? t('scan.title')} description={t('scan.description')} closeLabel={t('common.close')} className="max-w-md">
        <div className="space-y-4">
          {camera ? (
            <div className="relative overflow-hidden rounded-md bg-navy-950">
              <video ref={videoRef} className="aspect-square w-full object-cover" muted playsInline />
              <div className="pointer-events-none absolute inset-[15%] rounded-lg border-2 border-white/80" />
            </div>
          ) : (
            <Button variant="outline" className="w-full" onClick={() => (setCameraError(null), setCamera(true))}>
              <Camera />
              {t('scan.useCamera')}
            </Button>
          )}
          <canvas ref={canvasRef} className="hidden" />
          {camera && (
            <Button variant="ghost" size="sm" onClick={() => setCamera(false)}>
              <CameraOff />
              {t('scan.stopCamera')}
            </Button>
          )}
          {cameraError && <Alert variant="warning">{cameraError}</Alert>}
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (manual.trim()) onResult(manual.trim());
            }}
          >
            <FormField id="scan-manual" label={t('scan.manual')} className="flex-1">
              <Input id="scan-manual" autoFocus autoComplete="off" className="font-mono" value={manual} onChange={(e) => setManual(e.target.value)} />
            </FormField>
            <Button type="submit" disabled={busy || !manual.trim()}>
              <ScanLine />
              {t('scan.find')}
            </Button>
          </form>
          <p className="text-xs text-muted-foreground">{t('scan.manualHint')}</p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
