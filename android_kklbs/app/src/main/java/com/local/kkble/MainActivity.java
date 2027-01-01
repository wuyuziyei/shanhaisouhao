package com.local.kkble;

import android.Manifest;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.os.ParcelUuid;
import android.util.SparseArray;
import android.view.View;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * 配件探针 · 主界面
 *
 * 目标：把"防丢器配件"这类外设的广播指纹和服务/特征结构完整抓下来，
 * 因为 iOS 版 KKLbs 的二进制是 FairPlay 加密的，没法反编译，
 * 只能用安卓侧自己连上去、把协议录出来。
 */
public class MainActivity extends Activity {

    private static final int REQ_PERMS = 41;

    private BluetoothAdapter mAdapter;
    private BluetoothLeScanner mScanner;
    private boolean mScanning = false;

    private final LinkedHashMap<String, Row> mRows = new LinkedHashMap<>();
    private ArrayAdapter<String> mAdapterList;
    private ListView mList;
    private Button mScanBtn;

    private String mFilterServiceUuid = "";
    private String mFilterNamePrefix = "";

    private static final class Row {
        String address;
        String name;
        int rssi;
        List<String> services = new ArrayList<>();
        SparseArray<byte[]> manufacturer;
        int txPower = Integer.MIN_VALUE;
    }

    private final ScanCallback mScanCallback = new ScanCallback() {
        @Override
        public void onScanResult(int callbackType, ScanResult result) {
            handleResult(result);
        }

        @Override
        public void onBatchScanResults(List<ScanResult> results) {
            for (ScanResult r : results) {
                handleResult(r);
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        int pad = (int) (16 * getResources().getDisplayMetrics().density);
        root.setPadding(pad, pad, pad, pad);

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        mScanBtn = new Button(this);
        mScanBtn.setText("扫描");
        mScanBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                toggleScan();
            }
        });
        Button filterBtn = new Button(this);
        filterBtn.setText("过滤");
        filterBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showFilterDialog();
            }
        });
        Button exportBtn = new Button(this);
        exportBtn.setText("导出");
        exportBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                exportLog();
            }
        });
        bar.addView(mScanBtn, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        bar.addView(filterBtn, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        bar.addView(exportBtn, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        root.addView(bar);

        mList = new ListView(this);
        mAdapterList = new ArrayAdapter<String>(this, android.R.layout.simple_list_item_1, new ArrayList<String>());
        mList.setAdapter(mAdapterList);
        mList.setOnItemClickListener(new android.widget.AdapterView.OnItemClickListener() {
            @Override
            public void onItemClick(android.widget.AdapterView<?> parent, View view, int position, long id) {
                String addr = mList.getItemAtPosition(position) == null ? null : addrOf(position);
                if (addr == null) {
                    return;
                }
                Intent i = new Intent(MainActivity.this, GattActivity.class);
                i.putExtra(GattActivity.EXTRA_ADDRESS, addr);
                i.putExtra(GattActivity.EXTRA_NAME, nameOf(addr));
                startActivity(i);
            }
        });
        root.addView(mList, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

        setContentView(root);

        BluetoothManager bm = (BluetoothManager) getSystemService(Context.BLUETOOTH_SERVICE);
        mAdapter = bm == null ? null : bm.getAdapter();
        if (mAdapter == null) {
            Toast.makeText(this, "本机没有蓝牙", Toast.LENGTH_LONG).show();
        }
        mFilterServiceUuid = getPreferences(MODE_PRIVATE).getString("serviceUuid", "");
        mFilterNamePrefix = getPreferences(MODE_PRIVATE).getString("namePrefix", "");
    }

    private String addrOf(int position) {
        int i = 0;
        for (String key : mRows.keySet()) {
            if (i == position) {
                return key;
            }
            i++;
        }
        return null;
    }

    private String nameOf(String address) {
        Row r = mRows.get(address);
        return r == null ? address : r.name;
    }

    private void handleResult(ScanResult result) {
        if (result == null || result.getDevice() == null) {
            return;
        }
        String address = result.getDevice().getAddress();
        Row row = mRows.get(address);
        boolean isNew = row == null;
        if (row == null) {
            row = new Row();
            row.address = address;
            mRows.put(address, row);
        }
        row.rssi = result.getRssi();
        if (result.getScanRecord() != null) {
            if (result.getScanRecord().getDeviceName() != null) {
                row.name = result.getScanRecord().getDeviceName();
            }
            List<ParcelUuid> uuids = result.getScanRecord().getServiceUuids();
            row.services.clear();
            if (uuids != null) {
                for (ParcelUuid u : uuids) {
                    String s = uuidToString(u.getUuid());
                    if (!row.services.contains(s)) {
                        row.services.add(s);
                    }
                }
            }
            row.manufacturer = result.getScanRecord().getManufacturerSpecificData();
            row.txPower = result.getScanRecord().getTxPowerLevel();
        }
        if (row.name == null || row.name.isEmpty()) {
            row.name = result.getDevice().getName();
        }
        if (row.name == null || row.name.isEmpty()) {
            row.name = "(无名) " + address;
        }
        if (isNew) {
            ProtocolLog.add("scan", describe(row));
        }
        refreshList();
    }

    private String describe(Row row) {
        StringBuilder sb = new StringBuilder();
        sb.append("name=").append(row.name);
        sb.append(" addr=").append(row.address);
        sb.append(" rssi=").append(row.rssi);
        sb.append(" services=").append(row.services.isEmpty() ? "-" : join(row.services));
        if (row.manufacturer != null) {
            sb.append(" mfr=");
            for (int i = 0; i < row.manufacturer.size(); i++) {
                int id = row.manufacturer.keyAt(i);
                sb.append(String.format("%04X:", id)).append(hex(row.manufacturer.valueAt(i))).append(" ");
            }
        }
        if (row.txPower != Integer.MIN_VALUE) {
            sb.append(" txPower=").append(row.txPower);
        }
        return sb.toString();
    }

    private void refreshList() {
        List<String> lines = new ArrayList<>();
        for (Row row : mRows.values()) {
            StringBuilder sb = new StringBuilder();
            sb.append(row.name).append("\n");
            sb.append(row.address).append("  ").append(row.rssi).append("dBm");
            if (!row.services.isEmpty()) {
                sb.append("\n服务: ").append(join(row.services));
            }
            if (row.manufacturer != null && row.manufacturer.size() > 0) {
                sb.append("\n厂商数据: ");
                for (int i = 0; i < row.manufacturer.size(); i++) {
                    int id = row.manufacturer.keyAt(i);
                    sb.append(String.format("%04X:", id)).append(hex(row.manufacturer.valueAt(i))).append(" ");
                }
            }
            lines.add(sb.toString());
        }
        mAdapterList.clear();
        mAdapterList.addAll(lines);
        mAdapterList.notifyDataSetChanged();
    }

    private void toggleScan() {
        if (mScanning) {
            stopScan();
            return;
        }
        if (mAdapter == null) {
            return;
        }
        if (!mAdapter.isEnabled()) {
            Toast.makeText(this, "请先打开蓝牙", Toast.LENGTH_LONG).show();
            return;
        }
        if (!hasPermissions()) {
            requestPermissions(neededPermissions(), REQ_PERMS);
            return;
        }
        startScan();
    }

    private boolean hasPermissions() {
        for (String p : neededPermissions()) {
            if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) {
                return false;
            }
        }
        return true;
    }

    private String[] neededPermissions() {
        if (Build.VERSION.SDK_INT >= 31) {
            return new String[]{Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT};
        }
        return new String[]{Manifest.permission.ACCESS_FINE_LOCATION};
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_PERMS) {
            if (hasPermissions()) {
                startScan();
            } else {
                Toast.makeText(this, "没有蓝牙权限，无法扫描", Toast.LENGTH_LONG).show();
            }
        }
    }

    private void startScan() {
        if (mScanner == null) {
            mScanner = mAdapter.getBluetoothLeScanner();
        }
        if (mScanner == null) {
            Toast.makeText(this, "拿不到扫描器", Toast.LENGTH_LONG).show();
            return;
        }
        ScanSettings.Builder sb = new ScanSettings.Builder();
        sb.setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY);
        List<ScanFilter> filters = new ArrayList<>();
        String uuidText = mFilterServiceUuid.trim();
        if (!uuidText.isEmpty()) {
            try {
                UUID u = UUID.fromString(uuidText);
                filters.add(new ScanFilter.Builder().setServiceUuid(new ParcelUuid(u)).build());
            } catch (Exception e) {
                Toast.makeText(this, "服务 UUID 格式不对", Toast.LENGTH_SHORT).show();
            }
        }
        try {
            if (filters.isEmpty()) {
                mScanner.startScan(null, sb.build(), mScanCallback);
            } else {
                mScanner.startScan(filters, sb.build(), mScanCallback);
            }
            mScanning = true;
            mScanBtn.setText("停止");
            ProtocolLog.add("scan-start", "filters=" + (filters.isEmpty() ? "none" : uuidText));
        } catch (SecurityException e) {
            Toast.makeText(this, "扫描被系统拒绝：" + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    private void stopScan() {
        if (mScanner != null) {
            try {
                mScanner.stopScan(mScanCallback);
            } catch (SecurityException ignored) {
            }
        }
        mScanning = false;
        mScanBtn.setText("扫描");
        ProtocolLog.add("scan-stop", "");
    }

    @Override
    protected void onDestroy() {
        stopScan();
        super.onDestroy();
    }

    private void showFilterDialog() {
        final EditText svc = new EditText(this);
        svc.setText(mFilterServiceUuid);
        svc.setHint("服务 UUID，例如 181A");
        final EditText name = new EditText(this);
        name.setText(mFilterNamePrefix);
        name.setHint("名称前缀，例如 longyou");
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.addView(svc);
        box.addView(name);
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("扫描过滤")
                .setView(box)
                .setPositiveButton("保存", new android.app.AlertDialog.OnClickListener() {
                    @Override
                    public void onClick(android.app.AlertDialog dialog, int which) {
                        mFilterServiceUuid = svc.getText().toString().trim();
                        mFilterNamePrefix = name.getText().toString().trim();
                        getPreferences(MODE_PRIVATE).edit()
                                .putString("serviceUuid", mFilterServiceUuid)
                                .putString("namePrefix", mFilterNamePrefix).apply();
                        Toast.makeText(MainActivity.this, "已保存，下次扫描生效", Toast.LENGTH_SHORT).show();
                    }
                })
                .setNegativeButton("取消", null)
                .create();
        dlg.show();
    }

    private void exportLog() {
        String json = ProtocolLog.toJson();
        ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        if (cm != null) {
            cm.setPrimaryClip(ClipData.newPlainText("kkble-log", json));
        }
        Intent share = new Intent(Intent.ACTION_SEND);
        share.setType("text/plain");
        share.putExtra(Intent.EXTRA_SUBJECT, "配件探针日志");
        share.putExtra(Intent.EXTRA_TEXT, json);
        startActivity(Intent.createChooser(share, "导出协议日志"));
        ProtocolLog.add("export", "events=" + ProtocolLog.events().size());
    }

    // ---- 小工具 ----

    static String hex(byte[] data) {
        if (data == null) {
            return "";
        }
        StringBuilder sb = new StringBuilder();
        for (byte b : data) {
            sb.append(String.format("%02x", b & 0xff));
        }
        return sb.toString();
    }

    static String join(List<String> items) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < items.size(); i++) {
            if (i > 0) {
                sb.append(",");
            }
            sb.append(items.get(i));
        }
        return sb.toString();
    }

    static String uuidToString(UUID uuid) {
        if (uuid == null) {
            return "";
        }
        String s = uuid.toString().toUpperCase();
        if (s.startsWith("0000") && s.length() == 36) {
            return s.substring(4);
        }
        return s;
    }
}
