import { useRef } from 'react';
import { ExternalLink, MonitorUp, Play, X } from 'lucide-react';
import { useT } from '../i18n/translations.js';

function localLink(input: string) {
  try {
    const url = new URL(input);
    if (url.protocol === 'https:' && !url.username && !url.password &&
        /^(?:youtu\.be|(?:www\.|music\.|m\.)?youtube\.com)$/.test(url.host)) return url.href;
  } catch { /* Still typing the URL. */ }
  return 'https://www.youtube.com/';
}

export function YouTubeShare({ url, onShare }: { url: string; onShare: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const vi = useT().lang === 'vi';
  if (typeof navigator.mediaDevices?.getDisplayMedia !== 'function') return null;
  return (
    <>
      <button type="button" className="youtube-share" onClick={() => dialog.current?.showModal()}>
        <Play size={15} fill="currentColor" aria-hidden="true" /> YouTube
      </button>
      <dialog ref={dialog} className="youtube-sheet" aria-label="YouTube">
        <button type="button" className="apple-icon-btn float-right" aria-label={vi ? 'Đóng' : 'Close'}
          onClick={() => dialog.current?.close()}><X size={18} /></button>
        <h2>{vi ? 'Chiếu tab YouTube' : 'Share a YouTube tab'}</h2>
        <p>{vi ? 'Nếu video dừng trên trình duyệt chung, hãy phát video trên máy của bạn rồi quay lại đây.' :
          'If playback stops in the shared browser, play the video on your device and return here.'}</p>
        <a href={localLink(url)} target="_blank" rel="noopener noreferrer">
          {vi ? 'Mở YouTube trên máy này' : 'Open YouTube on this device'} <ExternalLink size={16} />
        </a>
        <p>{vi ? 'Chọn đúng tab video và bật chia sẻ âm thanh của tab. Mọi người trong phòng sẽ thấy nội dung tab bạn chọn.' :
          'Select the video tab and enable tab audio. Everyone in the room will see the tab you select.'}</p>
        <button type="button" className="apple-btn-prominent" onClick={() => {
          dialog.current?.close();
          onShare();
        }}><MonitorUp size={18} /> {vi ? 'Chọn tab để chiếu' : 'Choose tab to share'}</button>
      </dialog>
    </>
  );
}
