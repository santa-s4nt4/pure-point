import { Channel, invoke } from '@tauri-apps/api/core';
import { uid } from './model.js';
import { esc } from './xml.js';
import { releaseClipboardMedia } from './clipboard-media.js';
import {
  native, nativeMac, shortcutLabel, readCanvasClipboard, toData,
} from './platform.js';

// Native Edit > Copy/Paste and the macOS keyboard shortcuts send DOM clipboard
// events to the webview. Keep editable selections in their original store.
const mime = 'application/x-pure-point-clipboard';
const isImage = (type) => /^image\/(png|jpeg|gif|webp)$/i.test(type);

function selectionToken(data) {
  return data.token || data.html?.match(/data-pure-point-clipboard="([a-f0-9-]+)"/i)?.[1];
}

async function readBrowserClipboard(localToken) {
  if (!navigator.clipboard?.read)
    throw Error(`Press ${shortcutLabel('⌘V')} on the canvas to paste from the clipboard.`);
  const data = { html: '', text: '', images: [] };
  for (const item of await navigator.clipboard.read()) {
    if (!data.html && item.types.includes('text/html')) {
      data.html = await (await item.getType('text/html')).text();
      if (localToken && selectionToken(data) === localToken) return data;
    }
    const imageType = item.types.find(isImage);
    if (imageType) {
      const blob = await item.getType(imageType);
      data.images.push(
        new File([blob], 'Pasted image.' + imageType.split('/')[1], {
          type: imageType,
        })
      );
    }
    if (item.types.includes('text/plain')) {
      const text = await (await item.getType('text/plain')).text();
      data.text += (data.text ? '\n' : '') + text;
    }
  }
  return data;
}

export function objectClipboard({
  available,
  destination,
  capture,
  prepareImage,
  insert,
  insertExternal,
  onError,
}) {
  let clip;
  let pendingImage;
  let flushImage;
  let copySequence = 0;
  const broker =
    !native && typeof SharedWorker !== 'undefined'
      ? new SharedWorker(new URL('./clipboard-worker.js', import.meta.url)).port
      : null;
  function publish(copy) {
    if (native) {
      const media = [
        ...new Set(
          Object.values(copy.media?.assets || {})
            .map((a) => a?.token)
            .filter(Boolean)
        ),
      ];
      return invoke('store_selection', {
        token: copy.token,
        json: JSON.stringify(copy),
        media,
      });
    }
    broker?.postMessage({ copy });
    return Promise.resolve();
  }
  async function readSelection(token) {
    if (native) {
      const json = await invoke('read_selection', { token });
      return json && JSON.parse(json);
    }
    if (!broker) return null;
    const { port1, port2 } = new MessageChannel();
    return new Promise((resolve) => {
      port1.onmessage = ({ data }) => {
        port1.close();
        resolve(data);
      };
      broker.postMessage({ token }, [port2]);
    });
  }
  function copy(event) {
    // Chromium can target a previously edited textarea after its selection
    // loses focus. Route clipboard commands using the current focus owner.
    if (!available(document.activeElement) || !event.clipboardData) return;
    let next;
    try {
      next = capture();
      if (!next) return;
      const token = uid();
      const text =
        next.text ??
        next.items.map((o) => o.text || o.name || o.kind).join('\n');
      const html = `<span data-pure-point-clipboard="${token}">${esc(text)}</span>`;
      event.clipboardData.setData('text/plain', text);
      event.clipboardData.setData('text/html', html);
      event.clipboardData.setData(mime, token);
      event.preventDefault();
      const sequence = ++copySequence;
      releaseClipboardMedia(clip?.media).catch(onError);
      clip = { ...next, token };
      publish(clip).catch(onError);
      flushImage = null;
      pendingImage = writeImage(clip, sequence).catch((error) => {
        if (sequence === copySequence) onError(error);
      }).finally(() => {
        if (sequence === copySequence) pendingImage = null;
      });
    } catch (error) {
      releaseClipboardMedia(next?.media).catch(onError);
      onError(error);
    }
  }
  async function writeImage(copy, sequence) {
    const render = prepareImage(copy);
    if (!render) return;
    const { token } = copy;
    if (nativeMac) {
      // WebKit commits our marker after the copy event returns. Only promise
      // the PNG here. Internal paste reads the token without requesting it.
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (sequence !== copySequence) return;
      let rendering;
      async function supplyImage() {
        try {
          const frame = sequence === copySequence && await render();
          if (sequence === copySequence) await invoke('write_canvas_image', { token, ...frame });
          else await invoke('cancel_canvas_image', { token });
        } catch (error) {
          await invoke('cancel_canvas_image', { token });
          if (sequence === copySequence) onError(error);
        }
      }
      const supply = () => (rendering ??= supplyImage());
      const request = new Channel(supply);
      const owned = await invoke('promise_canvas_image', { token, request });
      if (owned && sequence === copySequence) {
        flushImage = async () => {
          if (rendering || await invoke('canvas_image_pending', { token })) await supply();
        };
      }
      return;
    }
    // Start the write during the copy gesture. Promise-valued representations
    // let us finish rendering after the event, including large slide images.
    const rendering = Promise.resolve().then(render);
    const html = rendering.then(async (blob) => {
      const src = await toData(blob);
      if (sequence !== copySequence) throw Error('Clipboard selection changed.');
      return new Blob([`<img data-pure-point-clipboard="${token}" src="${src}">`], {
        type: 'text/html',
      });
    });
    await navigator.clipboard.write([
      new ClipboardItem({ 'image/png': rendering, 'text/html': html }),
    ]);
  }
  async function place(data, slide, slidesOnly = false) {
    const canPaste = () =>
      destination() === slide && available(document.activeElement);
    if (!canPaste()) return;
    const token = selectionToken(data);
    if (token) {
      const local = token === clip?.token;
      const copy = local ? clip : await readSelection(token);
      if (copy) {
        try {
          if (canPaste() && (!slidesOnly || copy.slides)) insert(copy);
        } finally {
          if (!local) await releaseClipboardMedia(copy.media);
        }
        return;
      }
      if (!canPaste()) return;
    }
    if (slidesOnly) return;
    const text = (data.text || '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
    if (data.images.length || text)
      await insertExternal({ images: data.images, text }, slide);
  }
  function pasteNative(event) {
    event.preventDefault();
    const slide = destination();
    readCanvasClipboard().then((data) => place(data, slide)).catch(onError);
  }
  function paste(event) {
    if (!available(document.activeElement)) return;
    if (nativeMac && event.isTrusted) return pasteNative(event);
    const data = event.clipboardData;
    const html = data?.getData('text/html');
    const token = selectionToken({ token: data?.getData(mime), html });
    if (token && token === clip?.token) {
      event.preventDefault();
      place({ token }, destination()).catch(onError);
      return;
    }
    // DataTransfer is only readable during the paste event.
    let files = Array.from(data?.files || []);
    if (!files.length && data?.items) {
      files = Array.from(data.items, (item) => item.getAsFile()).filter(
        Boolean
      );
    }
    const transfer = {
      token,
      html,
      text: data?.getData('text/plain'),
      images: files.filter((f) => isImage(f.type)),
    };
    const hasFiles = files.length > 0 || data?.types.includes('Files');
    const fileUrls = /^file:/im.test(data?.getData('text/uri-list') || '');
    const hasContent =
      selectionToken(transfer) ||
      transfer.images.length > 0 ||
      (transfer.text && !hasFiles && !fileUrls);
    if (!hasContent) return;
    event.preventDefault();
    place(transfer, destination()).catch(onError);
  }
  if (nativeMac) document.addEventListener('keydown', (event) => {
    if (event.metaKey && !event.shiftKey && !event.altKey && !event.ctrlKey &&
        event.code === 'KeyV' && !event.defaultPrevented && available(document.activeElement))
      pasteNative(event);
  });
  document.addEventListener('copy', copy);
  document.addEventListener('paste', paste);
  return {
    async dispose() {
      if (nativeMac) {
        await pendingImage;
        await flushImage?.();
      }
      await releaseClipboardMedia(clip?.media);
    },
    copy() {
      document.execCommand('copy');
    },
    async paste(slidesOnly = false) {
      if (!available(document.activeElement)) return;
      const slide = destination();
      let data;
      if (nativeMac) data = await readCanvasClipboard();
      else {
        const writing = pendingImage;
        try {
          data = await readBrowserClipboard(clip?.token);
        } catch (error) {
          if (!writing || !['NotFoundError', 'DataError', 'AbortError'].includes(error.name))
            throw error;
        }
        if (writing && !data?.html && !data?.text && !data?.images.length) {
          await writing;
          data = await readBrowserClipboard(clip?.token);
        }
      }
      await place(data, slide, slidesOnly);
    },
  };
}
