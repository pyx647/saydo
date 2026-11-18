//! 共用的 HTTPS 客户端：用**系统**证书库（Windows = SChannel，macOS = Security），而不是内置的根证书表。
//! 公司 / 学校 / 校园网的代理会用自己的根证书重新签名 HTTPS：系统信任它，内置证书表不认（报 UnknownIssuer），
//! 所有走内置证书表的请求都会失败。语音输入的校正、云端转写等都从这里取客户端。

use std::sync::{Arc, OnceLock};

/// **不验证证书**的客户端：只在用户明确打开「跳过证书验证」时才用。连接是加密的，但对方是不是真服务器不再检查。
pub fn agent_insecure() -> &'static ureq::Agent {
    static A: OnceLock<ureq::Agent> = OnceLock::new();
    A.get_or_init(|| {
        let mut b = ureq::AgentBuilder::new();
        if let Ok(c) = native_tls::TlsConnector::builder().danger_accept_invalid_certs(true).danger_accept_invalid_hostnames(true).build() {
            b = b.tls_connector(Arc::new(c));
        }
        b.build()
    })
}

/// 带连接复用的 ureq 客户端（第二次起省掉 TLS 握手）
pub fn agent() -> &'static ureq::Agent {
    static A: OnceLock<ureq::Agent> = OnceLock::new();
    A.get_or_init(|| {
        let mut b = ureq::AgentBuilder::new();
        match native_tls::TlsConnector::new() {
            Ok(c) => b = b.tls_connector(Arc::new(c)),
            Err(e) => crate::log::log(&format!("net: native-tls unavailable, falling back to built-in roots: {e}")),
        }
        b.build()
    })
}
