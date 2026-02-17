import { NextRequest, NextResponse } from "next/server";

// Returns the upload preset and cloud name so the client
// can upload directly to Cloudinary (unsigned upload preset).
// No secret is exposed — unsigned presets are safe for client use.
export async function GET(req: NextRequest) {
  const preset    = process.env.CLOUDINARY_UPLOAD_PRESET;
  const cloudName = process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME;

  if (!preset || !cloudName ||
      preset === "PASTE_UPLOAD_PRESET_HERE" ||
      cloudName === "PASTE_CLOUD_NAME_HERE") {
    return NextResponse.json(
      { error: "Cloudinary not configured. Add NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME and CLOUDINARY_UPLOAD_PRESET to .env.local" },
      { status: 500 }
    );
  }

  return NextResponse.json({ preset, cloudName });
}
