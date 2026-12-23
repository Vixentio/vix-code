// Run xcrun swift scripts/demo-icon.swift from the repository root on macOS.
// The demo build ships the checked-in icon so it needs no drawing tools at build time.
import CoreGraphics
import CoreText
import Foundation
import ImageIO

let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let artwork = [16: "32x32", 32: "32x32", 64: "128x128", 128: "128x128", 256: "128x128@2x"]
let shots = root.appendingPathComponent("build/shots/demo-icon")
try FileManager.default.createDirectory(at: shots, withIntermediateDirectories: true)

let destination = root.appendingPathComponent("demo/mac/DemoIcon.icns")
let sizes = [16, 32, 128, 256, 512]
let icons = CGImageDestinationCreateWithURL(destination as CFURL, "com.apple.icns" as CFString, sizes.count * 2, nil)!

for points in sizes {
    for scale in [1, 2] {
        let pixels = points * scale
        let name = artwork[pixels] ?? "icon"
        let source = root.appendingPathComponent("src-tauri/icons/\(name).png")
        guard let png = CGImageSourceCreateWithURL(source as CFURL, nil),
              let original = CGImageSourceCreateImageAtIndex(png, 0, nil) else {
            fatalError("Cannot read \(source.path)")
        }

        let side = CGFloat(pixels)
        let canvas = CGRect(x: 0, y: 0, width: side, height: side)
        let context = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8,
                                bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.interpolationQuality = .high
        context.draw(original, in: canvas)

        // Lift the mark within the solid part of the tile, preserving its outer contour.
        context.saveGState()
        context.clip(to: CGRect(x: side * 0.16, y: side * 0.30, width: side * 0.68, height: side * 0.60))
        context.draw(original, in: canvas.offsetBy(dx: 0, dy: (side * 0.105).rounded()))
        context.restoreGState()

        // Clip the band to the original alpha, including the rounded lower corners.
        let top = (side * (pixels <= 32 ? 0.344 : 0.313)).rounded()
        context.setBlendMode(.sourceAtop)
        context.setFillColor(red: 0.73, green: 0.88, blue: 1, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: side, height: top))
        context.setFillColor(red: 0.04, green: 0.06, blue: 0.13, alpha: 1)

        // At 16 pixels the band alone distinguishes the demo.
        if pixels == 32 {
            // Fit the counters and stems to whole pixels at Dock size.
            let rows = [
                "###. #### #...# .##.",
                "#..# #... ##.## #..#",
                "#..# #### #.#.# #..#",
                "#..# #... #...# #..#",
                "#..# #... #...# #..#",
                "###. #### #...# .##.",
            ]
            for (row, line) in rows.enumerated() {
                for (column, cell) in line.enumerated() where cell == "#" {
                    context.fill(CGRect(x: 6 + column, y: 9 - row, width: 1, height: 1))
                }
            }
        } else if pixels > 32 {
            let font = CTFontCreateWithName("AvenirNext-Heavy" as CFString, side * 0.16, nil)
            let label = NSAttributedString(string: "DEMO", attributes: [
                NSAttributedString.Key(kCTFontAttributeName as String): font,
                NSAttributedString.Key(kCTKernAttributeName as String): side * 0.008,
                NSAttributedString.Key(kCTForegroundColorFromContextAttributeName as String): true,
            ])
            let line = CTLineCreateWithAttributedString(label)
            let bounds = CTLineGetBoundsWithOptions(line, .useGlyphPathBounds)
            context.textPosition = CGPoint(x: side / 2 - bounds.midX, y: (top + side * 0.096) / 2 - bounds.midY)
            CTLineDraw(line, context)
        }

        // ImageIO uses the resolution to distinguish 1x and 2x images with the same pixel count.
        let image = context.makeImage()!
        let dpi = [kCGImagePropertyDPIWidth: 72 * scale, kCGImagePropertyDPIHeight: 72 * scale]
        CGImageDestinationAddImage(icons, image, dpi as CFDictionary)

        if (scale == 1 && [32, 128].contains(points)) || pixels == 1024 {
            let file = shots.appendingPathComponent("demo-\(pixels).png")
            let output = CGImageDestinationCreateWithURL(file as CFURL, "public.png" as CFString, 1, nil)!
            CGImageDestinationAddImage(output, image, nil)
            guard CGImageDestinationFinalize(output) else { fatalError("Cannot write \(file.path)") }
        }
    }
}

guard CGImageDestinationFinalize(icons) else { fatalError("Cannot write \(destination.path)") }
