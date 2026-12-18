// On the website (a plain browser, not the desktop or Android app), provides `window.files`
// using what browsers can do, and registers the service worker so the site can be installed
// and opened offline. Does nothing in the apps, which bring their own `window.files`.

if (!window.files && !window.Capacitor?.isNativePlatform()) {
  // On computers, everything is sized relative to the screen, as in the desktop app (see
  // screenZoom in main.js). Zooming this way doesn't move the point where the phone layout starts
  // (640px), so it eases off in windows too narrow for it. Phones and tablets size pages themselves.
  const fitToScreen = () => {
    if (matchMedia('(pointer: coarse)').matches) {
      document.documentElement.style.zoom = '';
      document.documentElement.style.removeProperty('--zoom');
      return;
    }
    const zoom = Math.min(3, Math.max(0.75, Math.min(screen.width, screen.height) / 900));
    const used = zoom > 1 ? Math.max(1, Math.min(zoom, innerWidth / 640)) : zoom;
    document.documentElement.style.zoom = used;
    // The window's width in the page's (zoomed) pixels is 100vw / zoom (style.css)
    document.documentElement.style.setProperty('--zoom', used);
  };
  fitToScreen();
  window.addEventListener('resize', fitToScreen); // Also when moved to another screen

  // The type comes from the name: submissions can also be HTML or Python (fileMime, script.js)
  const pdfFile = (name, data) => new File([data], name, { type: typeof fileMime === 'function' ? fileMime(name) : 'application/pdf' });

  // Phones can hand files to other apps through the share sheet; most computers can't
  let canShareFiles = false;
  try {
    canShareFiles = !!navigator.canShare?.({ files: [pdfFile('test.pdf', new Uint8Array(1))] });
  } catch {}

  function download(name, blob) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  const shareCancelled = e => e?.name === 'AbortError';
  const shareable = files => {
    try {
      return !!navigator.canShare?.({ files });
    } catch {
      return false;
    }
  };

  window.files = {
    // PDFs can go to another app (e.g. Notability on an iPad) through the share sheet
    openWithChooser: canShareFiles,
    // Opens in a new tab, where the browser's own PDF viewer shows it
    // at `page`, if given (the browser's viewer reads it from the end of the link).
    // appId 'ask': the share sheet instead, to pick an app. The browser only opens it straight
    // after a tap, so if getting the PDF ready took too long, `needsTap` opens it from another.
    async openPdf(name, data, page, appId) {
      if (appId === 'ask' && canShareFiles) {
        const files = [new File([data], name, { type: 'application/pdf' })];
        const share = () => navigator.share({ files });
        try {
          await share();
          return { ok: true };
        } catch (e) {
          if (shareCancelled(e)) return { ok: true };
          if (e?.name === 'NotAllowedError') return { ok: false, needsTap: () => share().catch(() => {}) };
        }
      }
      // A named file rather than a plain blob, so passing it on from the viewer (e.g. to
      // Notability on an iPad) can keep the sheet's name
      const url = URL.createObjectURL(new File([data], name, { type: 'application/pdf' })) + (page > 1 ? `#page=${page}` : '');
      const tab = window.open(url, '_blank');
      // Blocked pop-up, or a phone browser that can't show PDFs in a tab: download instead
      if (!tab) download(name, new Blob([data], { type: 'application/pdf' }));
      return { ok: true };
    },

    // Drafts an email:
    // - Phone: the share sheet, with the PDFs, subject and message, so they can go to the email
    //   app. Sharing can't fill in who it's to, so the tutor's address is copied to paste in.
    //   Without PDFs, a mailto: link fills in everything.
    // - Computer: downloads the draft as an .eml file. Opening it in Outlook (new or classic)
    //   gives a new email with the PDFs attached.
    async draftEmail({ to, subject, body, attachments, eml, toName }) {
      // Phones only share some file types (PDFs and HTML, but not e.g. Python files)
      const files = attachments.map(a => pdfFile(a.name, a.data));
      if (canShareFiles && attachments.length && shareable(files)) {
        let copied = false;
        try {
          await navigator.clipboard.writeText(to);
          copied = true;
        } catch {}
        try {
          await navigator.share({ files, title: subject, text: body });
          return { ok: true, mode: 'share', copied, to };
        } catch (e) {
          return shareCancelled(e) ? { ok: true, mode: 'cancelled' } : { ok: false };
        }
      }
      if (canShareFiles && attachments.length) {
        // Files the phone won't share: downloaded, to attach from Downloads in the email app
        for (const f of files) download(f.name, f);
        location.href = `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
        return { ok: true, mode: 'mailto-downloaded' };
      }
      if (!attachments.length) {
        location.href = `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
        return { ok: true, mode: 'mailto' };
      }
      download(`Email to ${toName.replace(/[<>:"/\\|?*]/g, '')}.eml`, new Blob([eml], { type: 'message/rfc822' }));
      return { ok: true, mode: 'download' };
    },

    onImportFile() {},
  };

  // Only phones get Share; computers keep the Save button, which downloads
  if (canShareFiles) {
    window.files.sharePdf = async (name, data) => {
      const file = pdfFile(name, data);
      if (!shareable([file])) {
        download(name, file); // e.g. a Python file, which phones won't share
        return { ok: true };
      }
      try {
        await navigator.share({ files: [file], title: name });
        return { ok: true };
      } catch (e) {
        return { ok: shareCancelled(e) };
      }
    };
  }

  // Phones (touch screen with a camera API) get a Scan button. The scanner and OpenCV (about
  // 11 MB) only download the first time it's used, then the service worker keeps them.
  const isPhone = matchMedia('(pointer: coarse)').matches && !!navigator.mediaDevices?.getUserMedia;
  if (isPhone) {
    const loadScript = src => new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = reject;
      document.head.append(s);
    });
    let scannerLoaded = null;

    window.files.scanPdf = async onStatus => {
      try {
        if (!window.WebScanner) {
          onStatus('Loading the scanner… (the first time takes a little while)');
          scannerLoaded ||= Promise.all([
            loadScript('node_modules/@techstark/opencv-js/dist/opencv.js'),
            loadScript('scanner.js'),
          ]);
          await scannerLoaded;
        }
        return await window.WebScanner.scan();
      } catch {
        scannerLoaded = null;
        return { ok: false, error: "The scanner couldn't load. Check your connection and try again." };
      }
    };
  }

  // Deadline reminders (script.js), while the site is open. Phones only show notifications that
  // come from the service worker (sw.js), which also brings the app forward when one's clicked.
  if ('Notification' in window) {
    window.reminders = {
      note: 'On the website they show while Worksheets is open. Any missed while it was closed show when you next open it, if the deadline is still ahead.',
      permission: async () => (Notification.permission === 'default' ? 'prompt' : Notification.permission),
      request: () => Notification.requestPermission(),
      async show({ key, title, body }) {
        const options = { body, tag: key, icon: 'icons/icon-192.png' };
        const worker = await navigator.serviceWorker?.getRegistration();
        if (worker?.active) return worker.showNotification(title, options);
        new Notification(title, options).onclick = () => window.focus();
      },
    };
  }

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
