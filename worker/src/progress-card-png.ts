// Converts the Visual Daily Site Progress SVG into a crisp PNG using @cf-wasm/resvg/workerd + Poppins fonts.
import { Resvg } from "@cf-wasm/resvg/workerd";
import poppinsBold from "./fonts/Poppins-Bold.ttf";
import poppinsRegular from "./fonts/Poppins-Regular.ttf";
import { buildProgressCardSvg, type ProgressReportData } from "./progress-card-svg";

let cachedFonts: Uint8Array[] | null = null;

function fontBuffers(): Uint8Array[] {
  if (cachedFonts === null) {
    cachedFonts = [new Uint8Array(poppinsRegular), new Uint8Array(poppinsBold)];
  }
  return cachedFonts;
}

export async function renderProgressCardPng(report: ProgressReportData): Promise<Uint8Array> {
  const svg = buildProgressCardSvg(report);
  const resvg = await Resvg.async(svg, {
    fitTo: { mode: "width", value: 1080 },
    font: {
      fontBuffers: fontBuffers(),
      defaultFontFamily: "Poppins",
      sansSerifFamily: "Poppins",
    },
  });
  const rendered = resvg.render();
  try {
    return rendered.asPng();
  } finally {
    rendered.free();
    resvg.free();
  }
}
