import Foundation
import PDFKit
import AppKit
import ImageIO

@_silgen_name("sandbox_init")
func sandbox_init(_ profile: UnsafePointer<CChar>, _ flags: UInt64, _ error: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>) -> Int32
@_silgen_name("sandbox_free_error")
func sandbox_free_error(_ error: UnsafeMutablePointer<CChar>)

// Untrusted PDF bytes arrive only on stdin; no path or network interface.
// The supervising process enforces the deadline and the sandbox profile.
let imageMode = CommandLine.arguments == [CommandLine.arguments[0], "--image"]
if CommandLine.arguments.count > 1 && !imageMode { fputs("INVALID_ARGUMENTS\n", stderr); exit(1) }
let maxInput = imageMode ? 4 * 1024 * 1024 : 8 * 1024 * 1024
let maxPages = 12
let maxPixels = 4_000_000
let maxOutput = 8 * 1024 * 1024
func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}
// Warm platform frameworks using generated trusted content before applying the
// deny-default profile. No byte from stdin is read before sandbox_init succeeds.
let warmData = NSMutableData()
if let consumer = CGDataConsumer(data: warmData as CFMutableData) {
    var rect = CGRect(x: 0, y: 0, width: 2, height: 2)
    if let graphics = CGContext(consumer: consumer, mediaBox: &rect, nil) {
        graphics.beginPDFPage(nil); graphics.endPDFPage(); graphics.closePDF()
        _ = PDFDocument(data: warmData as Data)?.page(at: 0)
    }
}
_ = CGImageSourceGetTypeID()
let profile = """
(version 1)
(deny default)
(allow sysctl-read)
(allow file-read* (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/Library/Fonts"))
"""
var sandboxError: UnsafeMutablePointer<CChar>?
let sandboxResult = profile.withCString { sandbox_init($0, 0, &sandboxError) }
if sandboxResult != 0 {
    if let error = sandboxError { sandbox_free_error(error) }
    fail("PDF_SANDBOX_UNAVAILABLE")
}
let input = FileHandle.standardInput.readData(ofLength: maxInput + 1)
guard !input.isEmpty, input.count <= maxInput else { fail("PDF_INPUT_LIMIT") }
if imageMode {
    let noCache = [kCGImageSourceShouldCache:false] as CFDictionary
    guard let source = CGImageSourceCreateWithData(input as CFData, noCache), CGImageSourceGetCount(source) == 1,
          CGImageSourceGetStatus(source) == .statusComplete,
          let type = CGImageSourceGetType(source) as String?, ["public.png", "public.jpeg"].contains(type),
          let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, noCache) as? [CFString:Any],
          let width = properties[kCGImagePropertyPixelWidth] as? Int,
          let height = properties[kCGImagePropertyPixelHeight] as? Int,
          width > 0, height > 0, width <= 8192, height <= 8192, width * height <= maxPixels else { fail("IMAGE_INVALID_OR_LIMIT") }
    guard let image = CGImageSourceCreateImageAtIndex(source, 0, noCache), image.width == width, image.height == height,
          let context = CGContext(data: nil, width:width, height:height, bitsPerComponent:8, bytesPerRow:0,
                                  space:CGColorSpaceCreateDeviceRGB(), bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue) else { fail("IMAGE_DECODE_FAILED") }
    context.draw(image, in:CGRect(x:0,y:0,width:width,height:height))
    let result:[String:Any] = ["schema":"openbox.image.valid.v1", "mime":type == "public.png" ? "image/png" : "image/jpeg", "width":width, "height":height]
    guard let output = try? JSONSerialization.data(withJSONObject:result, options:[.sortedKeys]) else { fail("IMAGE_INVALID") }
    FileHandle.standardOutput.write(output); exit(0)
}
guard let pdf = PDFDocument(data: input), !pdf.isLocked else { fail("PDF_INVALID_OR_LOCKED") }
let count = pdf.pageCount
guard count > 0, count <= maxPages else { fail("PDF_PAGE_LIMIT") }
var pages = [[String: Any]]()
var total = 0
for index in 0..<count {
    guard let page = pdf.page(at: index) else { fail("PDF_PAGE_UNAVAILABLE") }
    let box = page.bounds(for: .mediaBox)
    guard box.width.isFinite, box.height.isFinite, box.width > 0, box.height > 0 else { fail("PDF_INVALID_PAGE") }
    let scale = min(2.0, sqrt(Double(maxPixels) / (box.width * box.height)))
    let width = Int(ceil(box.width * scale)), height = Int(ceil(box.height * scale))
    guard width > 0, height > 0, width <= 8192, height <= 8192, width * height <= maxPixels else { fail("PDF_PIXEL_LIMIT") }
    guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0), let context = NSGraphicsContext(bitmapImageRep: bitmap) else { fail("PDF_RENDER_FAILED") }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context
    NSColor.white.setFill()
    NSRect(x: 0, y: 0, width: width, height: height).fill()
    context.cgContext.scaleBy(x: scale, y: scale)
    context.cgContext.translateBy(x: -box.origin.x, y: -box.origin.y)
    page.draw(with: .mediaBox, to: context.cgContext)
    NSGraphicsContext.restoreGraphicsState()
    guard let png = bitmap.representation(using: .png, properties: [:]), !png.isEmpty else { fail("PDF_RENDER_FAILED") }
    guard png.count <= 4 * 1024 * 1024 else { fail("PDF_OUTPUT_LIMIT") }
    total += png.count
    guard total <= maxOutput else { fail("PDF_OUTPUT_LIMIT") }
    pages.append(["index": index, "width": width, "height": height, "mime": "image/png", "data": png.base64EncodedString()])
}
let output: [String: Any] = ["schema": "openbox.pdf.pages.v1", "pages": pages]
guard JSONSerialization.isValidJSONObject(output), let data = try? JSONSerialization.data(withJSONObject: output, options: [.sortedKeys]), data.count <= maxOutput * 2 else { fail("PDF_OUTPUT_LIMIT") }
FileHandle.standardOutput.write(data)
