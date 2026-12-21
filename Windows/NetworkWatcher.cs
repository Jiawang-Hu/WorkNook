using System;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Threading;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

internal static class NetworkWatcher
{
    [DllImport("advapi32.dll")]
    private static extern int RegNotifyChangeKeyValue(SafeRegistryHandle key, bool subtree, uint filter, SafeWaitHandle signal, bool asynchronous);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateMemoryResourceNotification(int type);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryMemoryResourceNotification(SafeWaitHandle handle, out bool signaled);

    internal static void Run()
    {
        using (var stop = new ManualResetEvent(false))
        using (var network = new AutoResetEvent(false))
        using (var proxy = new AutoResetEvent(false))
        using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Internet Settings"))
        using (var memory = new SafeWaitHandle(CreateMemoryResourceNotification(0), true))
        {
            var reader = new Thread(() => { Console.In.ReadToEnd(); stop.Set(); });
            reader.IsBackground = true;
            reader.Start();
            NetworkAddressChangedEventHandler address = (sender, e) => network.Set();
            NetworkAvailabilityChangedEventHandler availability = (sender, e) => network.Set();
            NetworkChange.NetworkAddressChanged += address;
            NetworkChange.NetworkAvailabilityChanged += availability;
            try
            {
                bool previous = false, armed = false;
                var handles = new WaitHandle[] { stop, network, proxy };
                while (true)
                {
                    if (!armed && key != null) armed = RegNotifyChangeKeyValue(key.Handle, true, 4, proxy.SafeWaitHandle, true) == 0;
                    bool low;
                    if (!memory.IsInvalid && QueryMemoryResourceNotification(memory, out low) && low != previous)
                    { previous = low; Console.WriteLine(low ? "low-memory" : "normal-memory"); }
                    int result = WaitHandle.WaitAny(handles, 2000);
                    if (result == 0) return;
                    if (result == 1) Console.WriteLine("network");
                    if (result == 2) { armed = false; Console.WriteLine("proxy"); }
                    Console.Out.Flush();
                }
            }
            finally
            {
                NetworkChange.NetworkAddressChanged -= address;
                NetworkChange.NetworkAvailabilityChanged -= availability;
            }
        }
    }
}
