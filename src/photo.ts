import { imageBlob, imageDimensions } from "./exchange";
// Keep tiny/imported images byte-identical. Camera photos are bounded for phone storage/decoding.
export async function preparePhoto(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type))
    throw Error("Выберите фото JPEG, PNG или WebP");
  if (file.size > 25 * 1024 * 1024)
    throw Error(
      "Исходное фото превышает 25 МиБ. Уменьшите его перед добавлением.",
    );
  const bytes = new Uint8Array(await file.arrayBuffer());
  const [width, height] = imageDimensions(bytes, file.type);
  if (!width || !height || width * height > 48000000)
    throw Error(
      "Слишком большое изображение. Уменьшите его перед добавлением.",
    );
  if (Math.max(width, height) <= 1600 && file.size <= 2 * 1024 * 1024)
    return imageBlob(bytes, file.type);
  const url = URL.createObjectURL(file),
    image = new Image();
  try {
    image.src = url;
    await image.decode();
    const scale = Math.min(
      1,
      1600 / Math.max(image.naturalWidth, image.naturalHeight),
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw Error("Не удалось подготовить фото");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const output = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(Error("Не удалось уменьшить фото"))),
        file.type === "image/jpeg" ? "image/jpeg" : "image/webp",
        0.85,
      ),
    );
    return imageBlob(new Uint8Array(await output.arrayBuffer()), output.type);
  } finally {
    URL.revokeObjectURL(url);
  }
}
