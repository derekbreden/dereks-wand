import QRCode from 'qrcode';

/**
 * Generate a crisp, spec-compliant SVG QR code suitable for iPhone Camera
 * scanning in both light and dark UI modes (always rendered with dark modules
 * on a bright white quiet zone).
 */
export async function generateQrSvg(text, options = {}) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error('QR payload must be a non-empty string');
  }
  const svg = await QRCode.toString(text, {
    type: 'svg',
    errorCorrectionLevel: options.errorCorrectionLevel || 'M',
    margin: options.margin ?? 2,
    width: options.width || 280,
    color: {
      dark: '#111111',
      light: '#ffffff',
    },
  });
  return svg.trim();
}
