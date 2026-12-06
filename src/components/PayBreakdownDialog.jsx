import { useEffect, useState } from 'react';
import { loadBreakdownImage, breakdownFileName } from '../lib/payBreakdownClient';

/** Print just the image, from a hidden frame, so the page around it doesn't print. */
function printImage(url) {
  const frame = document.createElement('iframe');
  frame.style.position = 'fixed';
  frame.style.width = '0';
  frame.style.height = '0';
  frame.style.border = '0';
  document.body.appendChild(frame);
  const doc = frame.contentWindow.document;
  doc.open();
  doc.write('<!doctype html><title>Pay breakdown</title><style>@page{margin:12mm}body{margin:0}img{width:100%}</style>');
  doc.close();
  const img = doc.createElement('img');
  img.onload = () => {
    frame.contentWindow.focus();
    frame.contentWindow.print();
    setTimeout(() => frame.remove(), 1000);
  };
  img.src = url;
  doc.body.appendChild(img);
}

/**
 * The pay breakdown for one payment, with Print, Share (from the phone, when it can share files)
 * and Download. The app never sends it anywhere: the owner shares it herself.
 * @requirements REQ-046
 */
export default function PayBreakdownDialog({ payment, onClose, loadImage = loadBreakdownImage }) {
  const [state, setState] = useState({ status: 'loading', blob: null, url: null, error: '' });
  const [shareError, setShareError] = useState('');

  // Fetch when the viewer opens, not on the tap: iOS only lets share() run straight from a tap.
  useEffect(() => {
    let cancelled = false;
    let url = null;
    loadImage(payment.id)
      .then((blob) => {
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setState({ status: 'ready', blob, url, error: '' });
      })
      .catch((err) => {
        if (!cancelled) setState({ status: 'error', blob: null, url: null, error: err?.message || 'The image could not be loaded' });
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [payment.id, loadImage]);

  const fileName = breakdownFileName(payment.employeeName, payment.startDate);
  const file = state.blob ? new File([state.blob], fileName, { type: 'image/png' }) : null;
  const canShare = !!file && typeof navigator !== 'undefined' && !!navigator.canShare?.({ files: [file] });

  const handleShare = () => {
    setShareError('');
    // Called directly in the tap handler, with no await before it (iOS).
    navigator.share({ files: [file], title: 'Pay breakdown' }).catch((err) => {
      if (err?.name !== 'AbortError') setShareError('Sharing didn’t work. Use Download instead.');
    });
  };

  const button = 'min-h-[44px] px-4 py-2 text-sm font-medium rounded-lg transition-colors';

  return (
    <div className="fixed inset-0 z-50">
      <div className="fixed inset-0 bg-black/40" onClick={onClose} />
      <div className="fixed inset-x-0 bottom-0 md:inset-0 md:flex md:items-center md:justify-center">
        <div
          role="dialog"
          aria-labelledby="pay-breakdown-title"
          className="relative bg-white rounded-t-2xl md:rounded-2xl shadow-xl w-full md:max-w-3xl md:mx-4 max-h-[90vh] flex flex-col"
          style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
        >
          <div className="p-5 flex items-center justify-between border-b border-slate-100">
            <h3 id="pay-breakdown-title" className="text-base font-semibold text-slate-900">
              Pay breakdown: {payment.employeeName || 'Removed employee'}
            </h3>
            <button type="button" onClick={onClose} className="text-sm text-slate-500 hover:text-slate-800 px-2 py-1">Close</button>
          </div>

          <div className="p-5 overflow-auto flex-1">
            {state.status === 'loading' && <p className="text-sm text-slate-500">Making the image…</p>}
            {state.status === 'error' && <p role="alert" className="text-sm text-red-700">{state.error}</p>}
            {state.status === 'ready' && (
              <img src={state.url} alt={`Pay breakdown for ${payment.employeeName || 'a removed employee'}`} className="w-full border border-slate-200 rounded-lg" />
            )}
            {shareError && <p role="alert" className="mt-3 text-sm text-red-700">{shareError}</p>}
          </div>

          {state.status === 'ready' && (
            <div className="p-5 pt-0 flex flex-wrap gap-3">
              <button type="button" onClick={() => printImage(state.url)} className={`${button} text-white bg-slate-800 hover:bg-slate-900`}>Print</button>
              {canShare && (
                <button type="button" onClick={handleShare} className={`${button} text-white bg-emerald-600 hover:bg-emerald-700`}>Share</button>
              )}
              <a href={state.url} download={fileName} className={`${button} inline-flex items-center text-slate-700 bg-slate-100 hover:bg-slate-200`}>Download</a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
