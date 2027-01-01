package com.local.kkble;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/** 协议日志：所有扫描/连接/读写事件都留痕，可导出成 JSON。 */
public final class ProtocolLog {

    public static final class Event {
        public final String time;
        public final String kind;
        public final String detail;

        Event(String time, String kind, String detail) {
            this.time = time;
            this.kind = kind;
            this.detail = detail;
        }
    }

    private static final List<Event> EVENTS = new ArrayList<>();
    private static final SimpleDateFormat FMT =
            new SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US);

    private ProtocolLog() {
    }

    public static synchronized void add(String kind, String detail) {
        EVENTS.add(new Event(FMT.format(new Date()), kind, detail));
        if (EVENTS.size() > 4000) {
            EVENTS.remove(0);
        }
    }

    public static synchronized List<Event> events() {
        return new ArrayList<>(EVENTS);
    }

    public static synchronized String toJson() {
        StringBuilder sb = new StringBuilder();
        sb.append("{\n  \"events\": [\n");
        for (int i = 0; i < EVENTS.size(); i++) {
            Event e = EVENTS.get(i);
            sb.append("    {\"time\": \"").append(esc(e.time))
              .append("\", \"kind\": \"").append(esc(e.kind))
              .append("\", \"detail\": \"").append(esc(e.detail)).append("\"}");
            if (i < EVENTS.size() - 1) {
                sb.append(",");
            }
            sb.append("\n");
        }
        sb.append("  ]\n}\n");
        return sb.toString();
    }

    public static synchronized String toText() {
        StringBuilder sb = new StringBuilder();
        for (Event e : EVENTS) {
            sb.append(e.time).append("  ").append(e.kind).append("  ").append(e.detail).append("\n");
        }
        return sb.toString();
    }

    private static String esc(String s) {
        if (s == null) {
            return "";
        }
        return s.replace("\\", "\\\\")
                .replace("\"", "\\\"")
                .replace("\n", "\\n")
                .replace("\r", "\\r")
                .replace("\t", "\\t");
    }
}
