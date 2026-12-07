// 1-tap preset chips (Client responsibility, Impact, Status) and split Camera + File upload control.
import type { PhotoUploadResult } from "./client";
import { btn, el } from "./dom";
import { errorText, hideMessage, showMessage, valueOf } from "./forms-common";

export const CLIENT_ROLE_CHIPS = [
  "Project Director",
  "CPM",
  "Structure Head",
  "Planning",
  "Billing / Commercial",
] as const;

export const IMPACT_PRESET_CHIPS = [
  "Work stopped",
  "Schedule delay",
  "Drawing pending",
  "ROW / Land",
  "Material / Plant",
  "Billing hold",
] as const;

export const STATUS_PRESET_CHIPS = [
  "Pending Client",
  "Follow-up sent",
  "Awaiting approval",
  "In progress at site",
] as const;

export function buildChipStrip(
  presets: readonly string[],
  getInput: () => HTMLInputElement | HTMLTextAreaElement | null,
  chipAttr: string,
): { readonly node: HTMLElement; readonly sync: () => void } {
  const buttons = presets.map((label) => {
    const b = btn(
      "quick-chip",
      [label],
      () => {
        const inp = getInput();
        if (inp === null) return;
        inp.value = inp.value.trim() === label ? "" : label;
        inp.dispatchEvent(new Event("input", { bubbles: true }));
        sync();
      },
      { [`data-${chipAttr}`]: label },
    );
    return { label, button: b };
  });
  const sync = (): void => {
    const cur = getInput()?.value.trim().toLowerCase() ?? "";
    for (const item of buttons) item.button.classList.toggle("is-active", cur === item.label.toLowerCase());
  };
  return { node: el("div", { class: "quick-chips" }, buttons.map((b) => b.button)), sync };
}

function attachUploadInput(
  fileInput: HTMLInputElement,
  getSite: () => string,
  uploadPhoto: ((file: File, siteName: string) => Promise<PhotoUploadResult>) | undefined,
  errMsg: HTMLElement,
  onStart: (file: File) => void,
  onSuccess: (res: PhotoUploadResult, file: File) => void,
  onFail: () => void,
): void {
  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (file === undefined || uploadPhoto === undefined) return;
    hideMessage(errMsg);
    onStart(file);
    fileInput.disabled = true;
    uploadPhoto(file, getSite()).then(
      (res) => {
        fileInput.disabled = false;
        onSuccess(res, file);
      },
      (err: unknown) => {
        fileInput.disabled = false;
        onFail();
        showMessage(errMsg, errorText(err));
      },
    );
  });
}

export function buildSplitMediaControl(
  getForm: () => HTMLFormElement,
  uploadPhoto: ((file: File, siteName: string) => Promise<PhotoUploadResult>) | undefined,
  errMsg: HTMLElement,
): { readonly node: HTMLElement; readonly syncPhoto: (photoKey: string, fileName?: string, mime?: string) => void } {
  const hiddenInput = el("input", { name: "photo_key", type: "hidden", value: "" }) as HTMLInputElement;
  const nameInput = el("input", { name: "attachment_name", type: "hidden", value: "" }) as HTMLInputElement;
  const mimeInput = el("input", { name: "attachment_mime", type: "hidden", value: "" }) as HTMLInputElement;
  const camInput = el("input", { type: "file", accept: "image/*", capture: "environment", class: "photo-file-input", "data-photo-input": "true" }) as HTMLInputElement;
  const docInput = el("input", { type: "file", accept: "image/*,.pdf,.xlsx,.xls,.docx,.doc,.pptx,.csv,.txt", class: "photo-file-input", "data-photo-file-input": "true" }) as HTMLInputElement;
  const thumbImg = el("img", { class: "media-thumb", alt: "Attached preview", hidden: "" }) as HTMLImageElement;
  const statusEl = el("span", { class: "photo-status" }, ["Optional (max 15 MB)"]);
  const clearBtn = btn("btn btn-clear-photo", ["Remove"], () => {
    camInput.value = "";
    docInput.value = "";
    thumbImg.hidden = true;
    thumbImg.removeAttribute("src");
    syncPhoto("", "", "");
  }, { hidden: "" });

  const syncPhoto = (photoKey: string, fileName = "", mime = ""): void => {
    hiddenInput.value = photoKey;
    nameInput.value = fileName;
    mimeInput.value = mime;
    clearBtn.hidden = photoKey === "";
    statusEl.textContent = photoKey !== "" ? `Attached: ${fileName || photoKey}` : "Optional (max 15 MB)";
    if (photoKey !== "" && mime.startsWith("image/")) {
      const prefix = typeof window !== "undefined" && window.location.pathname.startsWith("/issues") ? "/api/issues" : "/api/v2";
      thumbImg.src = `${prefix}/attachments/${photoKey}`;
      thumbImg.hidden = false;
    } else {
      thumbImg.hidden = true;
    }
  };

  for (const inp of [camInput, docInput]) {
    attachUploadInput(
      inp,
      () => valueOf(getForm(), "site_name"),
      uploadPhoto,
      errMsg,
      (f) => { statusEl.textContent = `Uploading ${f.name}...`; },
      (res, f) => syncPhoto(res.photo_key, res.attachment_name || f.name, res.content_type || f.type),
      () => syncPhoto(hiddenInput.value, nameInput.value, mimeInput.value),
    );
  }

  return {
    node: el("div", { class: "form-field photo-field" }, [
      el("span", {}, ["Photo or File (reaches Leadership & CEO/GM)"]),
      hiddenInput,
      nameInput,
      mimeInput,
      el("div", { class: "media-split-row" }, [
        el("label", { class: "media-btn" }, [el("span", {}, ["Take Photo"]), camInput]),
        el("label", { class: "media-btn" }, [el("span", {}, ["Attach File / PDF"]), docInput]),
      ]),
      el("div", { class: "photo-row" }, [thumbImg, statusEl, clearBtn]),
    ]),
    syncPhoto,
  };
}
