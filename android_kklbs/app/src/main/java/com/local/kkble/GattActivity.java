package com.local.kkble;

import android.app.Activity;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothProfile;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.TextView;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * 配件探针 · 服务与特征
 *
 * 连上配件后把 GATT 结构整棵树摊开：点特征可以读取 / 写入 / 订阅通知，
 * 每次交互都写进协议日志，用来还原 iOS 版 KKLbs 那套认证握手。
 */
public class GattActivity extends Activity {

    public static final String EXTRA_ADDRESS = "addr";
    public static final String EXTRA_NAME = "name";

    private static final UUID CCCD =
            UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");

    private BluetoothGatt mGatt;
    private BluetoothDevice mDevice;

    private final List<Item> mItems = new ArrayList<>();
    private ArrayAdapter<String> mAdapter;
    private ListView mList;
    private TextView mStatus;

    private static final class Item {
        BluetoothGattService service;
        BluetoothGattCharacteristic characteristic;
    }

    private final BluetoothGattCallback mCallback = new BluetoothGattCallback() {
        @Override
        public void onConnectionStateChange(BluetoothGatt gatt, int status, int newState) {
            ProtocolLog.add("gatt-state", "status=" + status + " newState=" + newState);
            if (newState == BluetoothProfile.STATE_CONNECTED) {
                try {
                    gatt.discoverServices();
                } catch (SecurityException e) {
                    ProtocolLog.add("error", "discoverServices: " + e.getMessage());
                }
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        mStatus.setText("已断开");
                    }
                });
            }
        }

        @Override
        public void onServicesDiscovered(BluetoothGatt gatt, int status) {
            ProtocolLog.add("services", "status=" + status);
            final List<Item> items = new ArrayList<>();
            for (BluetoothGattService svc : gatt.getServices()) {
                Item head = new Item();
                head.service = svc;
                items.add(head);
                for (BluetoothGattCharacteristic ch : svc.getCharacteristics()) {
                    Item it = new Item();
                    it.service = svc;
                    it.characteristic = ch;
                    items.add(it);
                }
            }
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    mItems.clear();
                    mItems.addAll(items);
                    mStatus.setText("已连接，服务 " + gatt.getServices().size() + " 个");
                    refresh();
                }
            });
        }

        @Override
        public void onCharacteristicRead(BluetoothGatt gatt, BluetoothGattCharacteristic characteristic, int status) {
            String value = MainActivity.hex(characteristic.getValue());
            ProtocolLog.add("read", characteristic.getUuid().toString() + " status=" + status
                    + " value=" + value);
            showValue("读取结果", characteristic.getUuid().toString() + "\nstatus=" + status
                    + "\nvalue=" + value);
        }

        @Override
        public void onCharacteristicWrite(BluetoothGatt gatt, BluetoothGattCharacteristic characteristic, int status) {
            ProtocolLog.add("write", characteristic.getUuid().toString() + " status=" + status);
        }

        @Override
        public void onDescriptorWrite(BluetoothGatt gatt, BluetoothGattDescriptor descriptor, int status) {
            ProtocolLog.add("descriptor", descriptor.getUuid().toString() + " status=" + status);
        }

        @Override
        public void onNotification(BluetoothGatt gatt, BluetoothGattCharacteristic characteristic) {
            String value = MainActivity.hex(characteristic.getValue());
            ProtocolLog.add("notify", characteristic.getUuid().toString() + " value=" + value);
            showValue("收到通知", characteristic.getUuid().toString() + "\nvalue=" + value);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        int pad = (int) (16 * getResources().getDisplayMetrics().density);
        root.setPadding(pad, pad, pad, pad);

        mStatus = new TextView(this);
        mStatus.setText("连接中…");
        root.addView(mStatus);

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        Button disconnect = new Button(this);
        disconnect.setText("断开");
        disconnect.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                disconnect();
            }
        });
        Button export = new Button(this);
        export.setText("导出");
        export.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                exportLog();
            }
        });
        bar.addView(disconnect, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        bar.addView(export, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        root.addView(bar);

        mList = new ListView(this);
        mAdapter = new ArrayAdapter<String>(this, android.R.layout.simple_list_item_1, new ArrayList<String>());
        mList.setAdapter(mAdapter);
        mList.setOnItemClickListener(new android.widget.AdapterView.OnItemClickListener() {
            @Override
            public void onItemClick(android.widget.AdapterView<?> parent, View view, int position, long id) {
                if (position < 0 || position >= mItems.size()) {
                    return;
                }
                Item it = mItems.get(position);
                if (it.characteristic != null) {
                    showCharacteristicMenu(it);
                }
            }
        });
        root.addView(mList, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);

        String address = getIntent().getStringExtra(EXTRA_ADDRESS);
        String name = getIntent().getStringExtra(EXTRA_NAME);
        mStatus.setText("连接 " + name + " …");
        if (address == null) {
            finish();
            return;
        }
        android.bluetooth.BluetoothManager bm =
                (android.bluetooth.BluetoothManager) getSystemService(Context.BLUETOOTH_SERVICE);
        mDevice = bm.getAdapter().getRemoteDevice(address);
        try {
            mGatt = mDevice.connectGatt(this, false, mCallback);
        } catch (SecurityException e) {
            ProtocolLog.add("error", "connectGatt: " + e.getMessage());
            Toast.makeText(this, "连接被系统拒绝（缺 BLUETOOTH_CONNECT 权限？）", Toast.LENGTH_LONG).show();
            finish();
        }
    }

    private void refresh() {
        List<String> lines = new ArrayList<>();
        for (Item it : mItems) {
            if (it.characteristic == null) {
                StringBuilder sb = new StringBuilder();
                sb.append("▸ 服务 ").append(MainActivity.uuidToString(it.service.getUuid()));
                sb.append("  [").append(props(it.service.getProperties())).append("]");
                lines.add(sb.toString());
            } else {
                BluetoothGattCharacteristic ch = it.characteristic;
                StringBuilder sb = new StringBuilder();
                sb.append("   · ").append(MainActivity.uuidToString(ch.getUuid()));
                sb.append("  [").append(props(ch.getProperties())).append("]");
                String v = MainActivity.hex(ch.getValue());
                if (!v.isEmpty()) {
                    sb.append("  值=").append(v);
                }
                lines.add(sb.toString());
            }
        }
        mAdapter.clear();
        mAdapter.addAll(lines);
        mAdapter.notifyDataSetChanged();
    }

    private String props(int p) {
        StringBuilder sb = new StringBuilder();
        if ((p & BluetoothGattCharacteristic.PROPERTY_READ) != 0) sb.append("读 ");
        if ((p & BluetoothGattCharacteristic.PROPERTY_WRITE) != 0) sb.append("写 ");
        if ((p & BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0) sb.append("写无响应 ");
        if ((p & BluetoothGattCharacteristic.PROPERTY_NOTIFY) != 0) sb.append("通知 ");
        if ((p & BluetoothGattCharacteristic.PROPERTY_INDICATE) != 0) sb.append("指示 ");
        if ((p & BluetoothGattCharacteristic.PROPERTY_SIGNED_WRITE) != 0) sb.append("签名写 ");
        return sb.toString().trim();
    }

    private void showCharacteristicMenu(final Item it) {
        final BluetoothGattCharacteristic ch = it.characteristic;
        String[] actions = {"读取", "写入（十六进制）", "订阅 / 取消通知", "复制 UUID"};
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle(MainActivity.uuidToString(ch.getUuid()) + "  " + props(ch.getProperties()))
                .setItems(actions, new android.app.AlertDialog.OnClickListener() {
                    @Override
                    public void onClick(android.app.AlertDialog dialog, int which) {
                        if (which == 0) {
                            read(ch);
                        } else if (which == 1) {
                            promptWrite(ch);
                        } else if (which == 2) {
                            toggleNotify(ch);
                        } else {
                            copyToClipboard(MainActivity.uuidToString(ch.getUuid()));
                        }
                    }
                })
                .setNegativeButton("关闭", null)
                .create();
        dlg.show();
    }

    private void read(BluetoothGattCharacteristic ch) {
        try {
            mGatt.readCharacteristic(ch);
            ProtocolLog.add("read-req", ch.getUuid().toString());
        } catch (SecurityException e) {
            ProtocolLog.add("error", "read: " + e.getMessage());
        }
    }

    private void promptWrite(final BluetoothGattCharacteristic ch) {
        final EditText input = new EditText(this);
        input.setHint("十六进制，例如 0102030405");
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("写入特征")
                .setView(input)
                .setPositiveButton("写入", new android.app.AlertDialog.OnClickListener() {
                    @Override
                    public void onClick(android.app.AlertDialog dialog, int which) {
                        write(ch, input.getText().toString().trim());
                    }
                })
                .setNegativeButton("取消", null)
                .create();
        dlg.show();
    }

    private void write(BluetoothGattCharacteristic ch, String hexText) {
        byte[] data = parseHex(hexText);
        if (data == null) {
            Toast.makeText(this, "十六进制格式不对", Toast.LENGTH_SHORT).show();
            return;
        }
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                mGatt.writeCharacteristic(ch, data, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
            } else {
                ch.setValue(data);
                mGatt.writeCharacteristic(ch);
            }
            ProtocolLog.add("write-req", ch.getUuid().toString() + " value=" + MainActivity.hex(data));
        } catch (SecurityException e) {
            ProtocolLog.add("error", "write: " + e.getMessage());
        }
    }

    private void toggleNotify(BluetoothGattCharacteristic ch) {
        try {
            boolean enable = !mGatt.setCharacteristicNotification(ch, true);
            BluetoothGattDescriptor d = ch.getDescriptor(CCCD);
            if (d != null) {
                if (Build.VERSION.SDK_INT >= 33) {
                    mGatt.writeDescriptor(d, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                } else {
                    d.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                    mGatt.writeDescriptor(d);
                }
            }
            ProtocolLog.add("notify-req", ch.getUuid().toString() + " enable=" + enable);
        } catch (SecurityException e) {
            ProtocolLog.add("error", "notify: " + e.getMessage());
        }
    }

    private void showValue(String title, String text) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(GattActivity.this)
                        .setTitle(title)
                        .setMessage(text)
                        .setPositiveButton("复制", new android.app.AlertDialog.OnClickListener() {
                            @Override
            public void onClick(android.app.AlertDialog dialog, int which) {
                                copyToClipboard(text);
                            }
                        })
                        .setNegativeButton("关闭", null)
                        .create();
                dlg.show();
            }
        });
    }

    private void copyToClipboard(String text) {
        ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        if (cm != null) {
            cm.setPrimaryClip(ClipData.newPlainText("kkble", text));
        }
        Toast.makeText(this, "已复制", Toast.LENGTH_SHORT).show();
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
    }

    private void disconnect() {
        try {
            if (mGatt != null) {
                mGatt.disconnect();
                mGatt.close();
            }
        } catch (SecurityException ignored) {
        }
        finish();
    }

    @Override
    protected void onDestroy() {
        try {
            if (mGatt != null) {
                mGatt.disconnect();
            }
        } catch (SecurityException ignored) {
        }
        super.onDestroy();
    }

    private static byte[] parseHex(String s) {
        if (s == null) {
            return null;
        }
        String t = s.replace(" ", "").replace(":", "").replace("-", "");
        if (t.isEmpty()) {
            return new byte[0];
        }
        if (t.length() % 2 != 0) {
            return null;
        }
        byte[] out = new byte[t.length() / 2];
        for (int i = 0; i < out.length; i++) {
            int hi = Character.digit(t.charAt(i * 2), 16);
            int lo = Character.digit(t.charAt(i * 2 + 1), 16);
            if (hi < 0 || lo < 0) {
                return null;
            }
            out[i] = (byte) ((hi << 4) | lo);
        }
        return out;
    }
}
