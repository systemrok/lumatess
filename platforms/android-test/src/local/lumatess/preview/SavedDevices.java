package local.lumatess.preview;

import java.io.IOException;
import java.net.Inet4Address;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.TreeMap;

/** UI-thread state. Remembering an address is not proof of current connectivity or unique cube identity. */
final class SavedDevices {
    static final int MAX_NAME = 64;
    private static final String PREFERRED = "preferred";
    private final Map<String,String> entries = new TreeMap<>();
    private String preferred;
    private Request current;

    static final class Request implements java.util.function.BooleanSupplier {
        final Inet4Address target; // null for discovery; discovery cannot be promoted to a preference
        private volatile boolean cancelled;
        private Request(Inet4Address target) { this.target = target; }
        @Override public boolean getAsBoolean() { return cancelled; }
    }

    SavedDevices(Map<String,?> stored) {
        for (Map.Entry<String,?> item : stored.entrySet()) {
            try { TittleStatus.privateIP(item.getKey()); } catch (IOException invalid) { continue; }
            if (item.getValue() instanceof String && validName((String)item.getValue()))
                entries.put(item.getKey(), ((String)item.getValue()).trim());
        }
        Object previous = stored.get(PREFERRED);
        if (previous instanceof String && entries.containsKey(previous)) preferred = (String)previous;
    }

    String preferred() { return preferred; }
    Map<String,String> names() { return Collections.unmodifiableMap(entries); }
    private static boolean validName(String value) {
        if (value == null || value.trim().isEmpty() || value.length() > MAX_NAME) return false;
        return value.codePoints().noneMatch(c -> Character.isISOControl(c) || Character.getType(c) == Character.FORMAT
                || Character.getType(c) == Character.SURROGATE || c == 0x2028 || c == 0x2029);
    }
    boolean rename(String ip, String name) {
        if (!entries.containsKey(ip) || !validName(name)) return false;
        entries.put(ip,name.trim());
        return true;
    }
    boolean forget(String ip) {
        if (!entries.containsKey(ip)) return false;
        cancel();
        entries.remove(ip);
        if (ip.equals(preferred)) preferred = null;
        return true;
    }
    Map<String,String> snapshot() {
        Map<String,String> values = new LinkedHashMap<>(entries);
        if (preferred != null) values.put(PREFERRED,preferred);
        return values;
    }

    Request beginCheck(String ip) throws IOException {
        cancel();
        return current = new Request(TittleStatus.privateIP(ip));
    }
    Request beginDiscovery() { cancel(); return current = new Request(null); }
    void cancel() {
        if (current != null) current.cancelled = true;
        current = null;
    }
    boolean finish(Request request) {
        if (request == null || request != current) return false;
        cancel();
        return true;
    }
    boolean verified(Request request, TittleStatus.Reply reply) {
        if (request == null || request.target == null || reply == null || !finish(request)) return false;
        preferred = request.target.getHostAddress();
        entries.putIfAbsent(preferred,reply.name);
        return true;
    }
}
