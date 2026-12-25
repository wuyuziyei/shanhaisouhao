import Foundation
import Compression

/// gzip（RFC1952）解码：剥离头部后用 Compression 框架做 raw DEFLATE 解压
enum Gzip {
    static func decode(_ data: Data) -> Data? {
        // 一律用相对 data.startIndex 的下标：Data 切片的下标空间不是从 0 开始的
        let base = data.startIndex
        guard data.count > 18,
              data[base] == 0x1f, data[base + 1] == 0x8b, data[base + 2] == 8 else { return nil }
        var idx = base + 10
        let flg = data[base + 3]
        if flg & 0x04 != 0 {
            guard idx + 1 < data.endIndex else { return nil }
            let xlen = Int(data[idx]) | (Int(data[idx + 1]) << 8)
            idx += 2 + xlen
        }
        if flg & 0x08 != 0 {
            while idx < data.endIndex && data[idx] != 0 { idx += 1 }
            idx += 1
        }
        if flg & 0x10 != 0 {
            while idx < data.endIndex && data[idx] != 0 { idx += 1 }
            idx += 1
        }
        if flg & 0x02 != 0 { idx += 2 }
        guard idx < data.endIndex else { return nil }
        return inflate(data.subdata(in: idx..<data.endIndex))
    }

    static func inflate(_ data: Data) -> Data? {
        if data.isEmpty { return Data() }
        var capacity = max(data.count * 4, 1 << 20)
        for _ in 0..<7 {
            var out = Data(count: capacity)
            let produced = out.withUnsafeMutableBytes { dst -> Int in
                guard let d = dst.baseAddress else { return 0 }
                return data.withUnsafeBytes { src -> Int in
                    guard let s = src.baseAddress else { return 0 }
                    return compression_decode_buffer(d, capacity, s, data.count, nil, COMPRESSION_ZLIB)
                }
            }
            if produced > 0 {
                out.removeSubrange((out.startIndex + produced)..<out.endIndex)
                return out
            }
            capacity *= 4
            if capacity > 512 * 1024 * 1024 { break }
        }
        return nil
    }
}
