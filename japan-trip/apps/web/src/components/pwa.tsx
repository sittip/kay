import { Download, Share } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { Button } from './ui/button';
import { Dialog } from './ui/dialog';

interface InstallEvent extends Event { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> }
let offer: InstallEvent | null = null;
const listeners = new Set<() => void>();
const changed = (e: InstallEvent | null) => { offer = e; listeners.forEach((l) => l()); };
// Listens from the first script on: the browser fires this once, possibly before React renders.
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); changed(e as InstallEvent); });
window.addEventListener('appinstalled', () => { changed(null); toast.success('Installed. Open Japan Trip from your home screen'); });

const standalone = () => matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
const isApple = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export function InstallButton({ className }: { className?: string }) {
  const event = useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => offer);
  const [help, setHelp] = useState(false);
  if (standalone() || (!event && !isApple)) return null;
  const install = async () => {
    if (!event) return setHelp(true);
    await event.prompt();
    await event.userChoice;
    changed(null);
  };
  return (
    <>
      <Button variant="outline" size="sm" className={className} onClick={install}><Download />Install app</Button>
      <Dialog open={help} onClose={() => setHelp(false)} title="Add to your home screen">
        <ol className="list-decimal space-y-2 pl-5">
          <li>Tap the Share button <Share className="inline size-4 align-text-bottom" aria-hidden /> in Safari.</li>
          <li>Choose <strong>Add to Home Screen</strong>.</li>
          <li>Tap <strong>Add</strong>.</li>
        </ol>
      </Dialog>
    </>
  );
}

/** Asks before reloading, so an update never interrupts a half-filled form. */
export function PwaUpdate() {
  const { needRefresh: [needRefresh], updateServiceWorker } = useRegisterSW({
    onRegisteredSW: (_url, r) => void (r && setInterval(() => navigator.onLine && r.update().catch(() => undefined), 60 * 60_000)),
  });
  useEffect(() => {
    if (needRefresh) toast('A new version is ready', { id: 'update', duration: Infinity, action: { label: 'Reload', onClick: () => void updateServiceWorker(true) } });
  }, [needRefresh, updateServiceWorker]);
  return null;
}
