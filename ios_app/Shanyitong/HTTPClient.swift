import Foundation

struct HTTPResult {
    var status: Int
    var headers: [String: String]
    var body: Data
    var text: String { String(data: body, encoding: .utf8) ?? "" }
}

final class HTTPClient {
    private let session: URLSession

    init() {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 30
        cfg.timeoutIntervalForResource = 120
        cfg.httpAdditionalHeaders = ["User-Agent": AppInfo.desktopUA]
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: cfg)
    }

    func get(_ urlString: String, timeout: TimeInterval = 12,
             headers: [String: String] = [:],
             completion: @escaping (Result<HTTPResult, Error>) -> Void) {
        request(urlString, method: "GET", headers: headers, body: nil, timeout: timeout, completion: completion)
    }

    func request(_ urlString: String, method: String, headers: [String: String] = [:],
                 body: Data? = nil, timeout: TimeInterval = 20,
                 completion: @escaping (Result<HTTPResult, Error>) -> Void) {
        guard let url = URL(string: urlString) else {
            completion(.failure(NSError(domain: "shydt", code: -1,
                userInfo: [NSLocalizedDescriptionKey: "网址无效"])))
            return
        }
        var req = URLRequest(url: url)
        req.httpMethod = method.uppercased()
        req.timeoutInterval = timeout
        req.httpShouldHandleCookies = true
        for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
        req.httpBody = body
        session.dataTask(with: req) { data, response, error in
            if let error = error {
                completion(.failure(error))
                return
            }
            guard let http = response as? HTTPURLResponse else {
                completion(.failure(NSError(domain: "shydt", code: -2,
                    userInfo: [NSLocalizedDescriptionKey: "响应无效"])))
                return
            }
            var headers: [String: String] = [:]
            for (k, v) in http.allHeaderFields {
                if let key = k as? String, let value = v as? String { headers[key] = value }
            }
            var body = data ?? Data()
            if body.count > 2, body[body.startIndex] == 0x1f,
               body[body.startIndex + 1] == 0x8b, let decoded = Gzip.decode(body) {
                body = decoded
            }
            completion(.success(HTTPResult(status: http.statusCode, headers: headers, body: body)))
        }.resume()
    }
}
