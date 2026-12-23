//! The Mac side of `avatars.rs`: ImageIO reads a picture and Core Graphics draws it again, small. Both are the system's
//! own and get its security updates.

use std::ffi::c_void;
use std::ptr::null;

use objc2::rc::autoreleasepool;

use super::Kind;

/// What GitHub is asked for (`avatarUrl(size:96)`), and the longer side of what the window gets.
const SIDE: u32 = 96;
/// The longer side of a picture that is decoded at all.
const MOST_SIDE: u32 = 1024;

type Ref = *const c_void;

#[repr(C)]
struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFBooleanTrue: Ref;
    static kCFBooleanFalse: Ref;
    static kCFTypeDictionaryKeyCallBacks: u8;
    static kCFTypeDictionaryValueCallBacks: u8;
    fn CFRelease(object: Ref);
    fn CFEqual(one: Ref, other: Ref) -> u8;
    fn CFDataCreate(allocator: Ref, bytes: *const u8, length: isize) -> Ref;
    fn CFDataCreateMutable(allocator: Ref, capacity: isize) -> Ref;
    fn CFDataGetBytePtr(data: Ref) -> *const u8;
    fn CFDataGetLength(data: Ref) -> isize;
    fn CFNumberCreate(allocator: Ref, kind: isize, value: Ref) -> Ref;
    fn CFNumberGetValue(number: Ref, kind: isize, value: *mut c_void) -> u8;
    fn CFStringCreateWithBytes(allocator: Ref, bytes: *const u8, length: isize, encoding: u32, external: u8) -> Ref;
    fn CFDictionaryCreate(allocator: Ref, keys: *const Ref, values: *const Ref, count: isize, for_keys: Ref, for_values: Ref) -> Ref;
    fn CFDictionaryGetValue(dictionary: Ref, key: Ref) -> Ref;
}

#[link(name = "ImageIO", kind = "framework")]
extern "C" {
    static kCGImageSourceShouldCache: Ref;
    static kCGImageSourceCreateThumbnailFromImageAlways: Ref;
    static kCGImageSourceCreateThumbnailWithTransform: Ref;
    static kCGImageSourceThumbnailMaxPixelSize: Ref;
    static kCGImagePropertyPixelWidth: Ref;
    static kCGImagePropertyPixelHeight: Ref;
    fn CGImageSourceCreateWithData(data: Ref, options: Ref) -> Ref;
    fn CGImageSourceGetType(source: Ref) -> Ref;
    fn CGImageSourceCopyPropertiesAtIndex(source: Ref, index: usize, options: Ref) -> Ref;
    fn CGImageSourceCreateThumbnailAtIndex(source: Ref, index: usize, options: Ref) -> Ref;
    fn CGImageDestinationCreateWithData(data: Ref, kind: Ref, count: usize, options: Ref) -> Ref;
    fn CGImageDestinationAddImage(destination: Ref, image: Ref, properties: Ref);
    fn CGImageDestinationFinalize(destination: Ref) -> bool;
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    static kCGColorSpaceSRGB: Ref;
    fn CGColorSpaceCreateWithName(name: Ref) -> Ref;
    fn CGImageGetWidth(image: Ref) -> usize;
    fn CGImageGetHeight(image: Ref) -> usize;
    fn CGBitmapContextCreate(data: *mut c_void, width: usize, height: usize, bits: usize, row: usize, space: Ref, info: u32) -> Ref;
    fn CGBitmapContextCreateImage(context: Ref) -> Ref;
    fn CGContextDrawImage(context: Ref, place: Rect, image: Ref);
}

const SINT64: isize = 4;
const UTF8: u32 = 0x0800_0100;
/// kCGImageAlphaPremultipliedLast.
const PREMULTIPLIED_LAST: u32 = 1;

/// An object this code owns: released once, when it goes. Never null.
struct Own(Ref);

impl Own {
    fn new(object: Ref) -> Option<Self> {
        (!object.is_null()).then_some(Own(object))
    }
}

impl Drop for Own {
    fn drop(&mut self) {
        // SAFETY: made only from what a Create or Copy function returned, which is ours to release once.
        unsafe { CFRelease(self.0) }
    }
}

fn string(text: &str) -> Option<Own> {
    // SAFETY: the bytes are valid UTF-8 of that length and are copied.
    Own::new(unsafe { CFStringCreateWithBytes(null(), text.as_ptr(), text.len() as isize, UTF8, 0) })
}

fn dictionary<const N: usize>(entries: [(Ref, Ref); N]) -> Option<Own> {
    let (keys, values) = (entries.map(|e| e.0), entries.map(|e| e.1));
    // SAFETY: N keys and values, each a live CF object the dictionary retains.
    Own::new(unsafe {
        CFDictionaryCreate(
            null(),
            keys.as_ptr(),
            values.as_ptr(),
            N as isize,
            (&raw const kCFTypeDictionaryKeyCallBacks).cast(),
            (&raw const kCFTypeDictionaryValueCallBacks).cast(),
        )
    })
}

/// The first picture in `bytes`, turned upright and at most `SIDE` on its longer side, in sRGB as a PNG. None unless
/// ImageIO agrees on its kind and says, from its header alone, that it's at most `MOST_SIDE`.
pub(super) fn draw(kind: Kind, bytes: &[u8]) -> Option<Vec<u8>> {
    // SAFETY: every object is checked for null before use and lives in its `Own` until the end; `CGImageSourceGetType`
    // and `CFDictionaryGetValue` return borrowed objects, used while their owner lives. The context has its own memory.
    autoreleasepool(|_| unsafe {
        let data = Own::new(CFDataCreate(null(), bytes.as_ptr(), bytes.len() as isize))?;
        let plain = dictionary([(kCGImageSourceShouldCache, kCFBooleanFalse)])?;
        let source = Own::new(CGImageSourceCreateWithData(data.0, plain.0))?;
        let expected = string(match kind {
            Kind::Png => "public.png",
            Kind::Jpeg => "public.jpeg",
            Kind::Gif => "com.compuserve.gif",
            Kind::WebP => "org.webmproject.webp",
        })?;
        let said = CGImageSourceGetType(source.0);
        if said.is_null() || CFEqual(said, expected.0) == 0 {
            return None;
        }

        let about = Own::new(CGImageSourceCopyPropertiesAtIndex(source.0, 0, plain.0))?;
        for side in [kCGImagePropertyPixelWidth, kCGImagePropertyPixelHeight] {
            let (number, mut value) = (CFDictionaryGetValue(about.0, side), 0i64);
            if number.is_null()
                || CFNumberGetValue(number, SINT64, (&raw mut value).cast()) == 0
                || !(1..=i64::from(MOST_SIDE)).contains(&value)
            {
                return None;
            }
        }

        let side = i64::from(SIDE);
        let side = Own::new(CFNumberCreate(null(), SINT64, (&raw const side).cast()))?;
        let how = dictionary([
            (kCGImageSourceCreateThumbnailFromImageAlways, kCFBooleanTrue),
            (kCGImageSourceCreateThumbnailWithTransform, kCFBooleanTrue),
            (kCGImageSourceThumbnailMaxPixelSize, side.0),
        ])?;
        let image = Own::new(CGImageSourceCreateThumbnailAtIndex(source.0, 0, how.0))?;
        let (width, height) = (CGImageGetWidth(image.0), CGImageGetHeight(image.0));
        if width.max(height) > SIDE as usize {
            return None;
        }

        // Drawn into pixels of our own: nothing of the file but what it looks like goes on.
        let space = Own::new(CGColorSpaceCreateWithName(kCGColorSpaceSRGB))?;
        let context = Own::new(CGBitmapContextCreate(
            std::ptr::null_mut(),
            width,
            height,
            8,
            0,
            space.0,
            PREMULTIPLIED_LAST,
        ))?;
        let whole = Rect {
            x: 0.0,
            y: 0.0,
            width: width as f64,
            height: height as f64,
        };
        CGContextDrawImage(context.0, whole, image.0);
        let drawn = Own::new(CGBitmapContextCreateImage(context.0))?;

        let out = Own::new(CFDataCreateMutable(null(), 0))?;
        let png = string("public.png")?;
        let writer = Own::new(CGImageDestinationCreateWithData(out.0, png.0, 1, null()))?;
        CGImageDestinationAddImage(writer.0, drawn.0, null());
        if !CGImageDestinationFinalize(writer.0) {
            return None;
        }
        let (start, length) = (CFDataGetBytePtr(out.0), CFDataGetLength(out.0));
        (!start.is_null() && length > 0).then(|| std::slice::from_raw_parts(start, length as usize).to_vec())
    })
}
