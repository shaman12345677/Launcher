import AppKit

let source = URL(fileURLWithPath: CommandLine.arguments[1])
let iconset = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)

guard let image = NSImage(contentsOf: source),
      let tiff = image.tiffRepresentation,
      let rep = NSBitmapImageRep(data: tiff) else {
    fputs("nepodařilo se načíst \(source.path)\n", stderr)
    exit(1)
}

let width = rep.pixelsWide
let height = rep.pixelsHigh
var minX = width
var minY = height
var maxX = 0
var maxY = 0
for y in 0..<height {
    for x in 0..<width {
        guard let color = rep.colorAt(x: x, y: y), color.alphaComponent > 0.04 else { continue }
        minX = min(minX, x)
        minY = min(minY, y)
        maxX = max(maxX, x)
        maxY = max(maxY, y)
    }
}

let centerX = CGFloat(minX + maxX) / 2
let centerY = CGFloat(minY + maxY) / 2
let side = CGFloat(max(maxX - minX, maxY - minY) + 8)
let crop = CGRect(
    x: centerX - side / 2,
    y: centerY - side / 2,
    width: side,
    height: side
)

func png(pixels: Int) throws -> Data {
    guard let canvas = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: pixels,
        pixelsHigh: pixels,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    ) else {
        throw NSError(domain: "icon", code: 1)
    }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: canvas)
    NSColor.clear.setFill()
    NSRect(x: 0, y: 0, width: pixels, height: pixels).fill()
    // Větší než plátno, ať modrá ikona vyplní masku systému a nezůstane tmavý podklad.
    let scale: CGFloat = 1.38
    let drawSide = CGFloat(pixels) * scale
    let origin = (CGFloat(pixels) - drawSide) / 2
    let target = NSRect(x: origin, y: origin, width: drawSide, height: drawSide)
    let from = NSRect(
        x: crop.origin.x,
        y: CGFloat(height) - crop.origin.y - crop.height,
        width: crop.width,
        height: crop.height
    )
    image.draw(in: target, from: from, operation: .copy, fraction: 1)
    NSGraphicsContext.restoreGraphicsState()
    guard let data = canvas.representation(using: .png, properties: [:]) else {
        throw NSError(domain: "icon", code: 2)
    }
    return data
}

try? FileManager.default.removeItem(at: iconset)
try FileManager.default.createDirectory(at: iconset, withIntermediateDirectories: true)
let sizes = [
    (16, "icon_16x16.png"),
    (32, "icon_16x16@2x.png"),
    (32, "icon_32x32.png"),
    (64, "icon_32x32@2x.png"),
    (128, "icon_128x128.png"),
    (256, "icon_128x128@2x.png"),
    (256, "icon_256x256.png"),
    (512, "icon_256x256@2x.png"),
    (512, "icon_512x512.png"),
    (1024, "icon_512x512@2x.png"),
]
for (pixels, name) in sizes {
    try png(pixels: pixels).write(to: iconset.appendingPathComponent(name))
}
print("oříznuto \(Int(side)) px")
