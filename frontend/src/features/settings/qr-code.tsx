import qrcode from "qrcode-generator"
import { useMemo } from "react"

/**
 * A QR code of `value` as SVG squares (#210). Dark on white whatever the
 * theme: authenticator apps read dark modules on a light background, with a
 * quiet zone of four modules around them.
 */
export function QrCode({
  value,
  label,
  size = 192,
}: {
  value: string
  label: string
  size?: number
}) {
  const { count, path } = useMemo(() => {
    const qr = qrcode(0, "M")
    qr.addData(value)
    qr.make()
    const count = qr.getModuleCount()
    let path = ""
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (qr.isDark(row, col)) path += `M${col + 4},${row + 4}h1v1h-1z`
      }
    }
    return { count, path }
  }, [value])
  const box = count + 8

  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${box} ${box}`}
      width={size}
      height={size}
      shapeRendering="crispEdges"
      className="rounded-md"
    >
      <rect width={box} height={box} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  )
}
