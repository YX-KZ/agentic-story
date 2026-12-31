//! Three C library functions that older Linux systems do not have.
//!
//! The prebuilt ONNX Runtime library was compiled against glibc 2.38 or newer,
//! where C's number parsers are called `__isoc23_strtol` and so on. Ubuntu
//! 22.04 has glibc 2.35, so without these the app does not link there, and a
//! build made on a newer system would not start there.
//!
//! Each one forwards to the ordinary function. The only difference is that the
//! C23 versions also read `0b` binary numbers (with base 0 or 2), which the
//! older functions do not.
//!
//! Remove this file when the oldest supported Linux has glibc 2.38.

use std::ffi::{c_char, c_int, c_long, c_longlong, c_ulonglong};

extern "C" {
    fn strtol(text: *const c_char, end: *mut *mut c_char, base: c_int) -> c_long;
    fn strtoll(text: *const c_char, end: *mut *mut c_char, base: c_int) -> c_longlong;
    fn strtoull(text: *const c_char, end: *mut *mut c_char, base: c_int) -> c_ulonglong;
}

/// # Safety
/// Same contract as C's `strtol`.
#[no_mangle]
pub unsafe extern "C" fn __isoc23_strtol(
    text: *const c_char,
    end: *mut *mut c_char,
    base: c_int,
) -> c_long {
    strtol(text, end, base)
}

/// # Safety
/// Same contract as C's `strtoll`.
#[no_mangle]
pub unsafe extern "C" fn __isoc23_strtoll(
    text: *const c_char,
    end: *mut *mut c_char,
    base: c_int,
) -> c_longlong {
    strtoll(text, end, base)
}

/// # Safety
/// Same contract as C's `strtoull`.
#[no_mangle]
pub unsafe extern "C" fn __isoc23_strtoull(
    text: *const c_char,
    end: *mut *mut c_char,
    base: c_int,
) -> c_ulonglong {
    strtoull(text, end, base)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::CString;

    #[test]
    fn numbers_parse_like_the_ordinary_functions() {
        let text = CString::new("-42 rest").unwrap();
        let mut end: *mut c_char = std::ptr::null_mut();
        unsafe {
            assert_eq!(__isoc23_strtol(text.as_ptr(), &mut end, 10), -42);
            assert_eq!(end.cast_const(), text.as_ptr().add(3));
            assert_eq!(__isoc23_strtoll(text.as_ptr(), &mut end, 10), -42);
            assert_eq!(end.cast_const(), text.as_ptr().add(3));
        }
        let largest = CString::new(u64::MAX.to_string()).unwrap();
        let parsed = unsafe { __isoc23_strtoull(largest.as_ptr(), std::ptr::null_mut(), 10) };
        assert_eq!(parsed, u64::MAX);
    }
}
