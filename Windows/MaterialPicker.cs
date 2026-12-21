using System;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// The standard Windows file dialog navigates into a folder on Open. A second
// button inside that same dialog accepts the selected files and folders together.
public static class MaterialPicker
{
    private const uint SelectItems = 1001;
    private const int Cancelled = unchecked((int)0x800704C7);
    [DllImport("user32.dll")]
    private static extern uint GetClipboardSequenceNumber();
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SetCurrentProcessExplicitAppUserModelID(string appId);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SHParseDisplayName(string name, IntPtr context, out IntPtr item, uint attributes, out uint result);
    [DllImport("shell32.dll")]
    private static extern IntPtr ILFindLastID(IntPtr item);
    [DllImport("shell32.dll")]
    private static extern int SHOpenFolderAndSelectItems(IntPtr folder, uint count, [MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 1)] IntPtr[] items, uint flags);

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            // A detached updater has pipes but no console whose code page we can set.
            if (args.Length == 1 && args[0] == "--install-update")
            {
                using (var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false, true)))
                using (var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)))
                    UpdateInstaller.Run(new JavaScriptSerializer().Deserialize<UpdateInstaller.Request>(input.ReadToEnd()), output);
                return 0;
            }
            Console.OutputEncoding = new UTF8Encoding(false);
            SetCurrentProcessExplicitAppUserModelID("WorkNook.MaterialPicker");
            if (args.Length == 1 && args[0] == "--clipboard-sequence")
            {
                Console.WriteLine(GetClipboardSequenceNumber());
                return 0;
            }
            if (args.Length == 1 && args[0] == "--read-file-clipboard")
            {
                var files = Clipboard.GetFileDropList();
                var paths = new string[files.Count];
                files.CopyTo(paths, 0);
                Console.WriteLine(new JavaScriptSerializer().Serialize(paths));
                return 0;
            }
            if (args.Length == 1 && args[0] == "--write-file-clipboard")
            {
                Console.InputEncoding = new UTF8Encoding(false);
                var files = new StringCollection();
                files.AddRange(new JavaScriptSerializer().Deserialize<string[]>(Console.In.ReadToEnd()));
                Clipboard.SetFileDropList(files);
                return 0;
            }
            if (args.Length == 1 && args[0] == "--reveal")
            {
                Console.InputEncoding = new UTF8Encoding(false);
                Reveal(new JavaScriptSerializer().Deserialize<string[]>(Console.In.ReadToEnd()));
                return 0;
            }
            if (args.Length == 1 && args[0] == "--associations")
            {
                Console.InputEncoding = new UTF8Encoding(false);
                var files = new JavaScriptSerializer().Deserialize<string[]>(Console.In.ReadToEnd());
                Console.WriteLine(new JavaScriptSerializer().Serialize(ShellAssociations.Common(files)));
                return 0;
            }
            if (args.Length == 1 && args[0] == "--open-association")
            {
                Console.InputEncoding = new UTF8Encoding(false);
                ShellAssociations.Open(new JavaScriptSerializer().Deserialize<ShellAssociations.OpenRequest>(Console.In.ReadToEnd()));
                return 0;
            }
            if (args.Length == 1 && args[0] == "--watch-network")
            {
                NetworkWatcher.Run();
                return 0;
            }
            var owner = new IntPtr(long.Parse(args[0]));
            var dialog = (IFileOpenDialog)new FileOpenDialog();
            var events = new PickerEvents(dialog);
            uint cookie;
            uint options;
            dialog.GetOptions(out options);
            dialog.SetOptions(options | 0x40 | 0x200 | 0x800 | 0x1000); // filesystem, multiselect, existing paths/files
            dialog.SetTitle("从磁盘选择导入");
            dialog.SetOkButtonLabel("选择文件");
            dialog.SetFileNameLabel("文件名");
            ((IFileDialogCustomize)dialog).AddPushButton(SelectItems, "选择所选文件或文件夹");
            dialog.Advise(events, out cookie);
            try
            {
                int result = dialog.Show(owner);
                if (result == Cancelled) Console.WriteLine("null");
                else
                {
                    Marshal.ThrowExceptionForHR(result);
                    var paths = events.Paths;
                    if (paths == null)
                    {
                        IShellItemArray items;
                        dialog.GetResults(out items);
                        paths = ReadItems(items);
                    }
                    Console.WriteLine(new JavaScriptSerializer().Serialize(paths));
                }
            }
            finally
            {
                dialog.Unadvise(cookie);
                Marshal.ReleaseComObject(dialog);
            }
            return 0;
        }
        catch (Exception error)
        {
            if (args.Length == 1 && args[0] == "--install-update")
            {
                using (var diagnostic = new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false)))
                    diagnostic.WriteLine(error.Message);
            }
            return 1;
        }
    }

    private static IntPtr ParseItem(string path)
    {
        IntPtr item;
        uint attributes;
        Marshal.ThrowExceptionForHR(SHParseDisplayName(path, IntPtr.Zero, out item, 0, out attributes));
        return item;
    }

    private static void Reveal(string[] paths)
    {
        if (paths == null || paths.Length == 0) return;
        string parent = Path.GetDirectoryName(paths[0]);
        var fullItems = new List<IntPtr>();
        IntPtr folder = IntPtr.Zero;
        try
        {
            folder = ParseItem(parent);
            foreach (string path in paths)
            {
                if (!String.Equals(Path.GetDirectoryName(path), parent, StringComparison.OrdinalIgnoreCase))
                    throw new ArgumentException();
                fullItems.Add(ParseItem(path));
            }
            IntPtr[] children = fullItems.ConvertAll(ILFindLastID).ToArray();
            Marshal.ThrowExceptionForHR(SHOpenFolderAndSelectItems(folder, (uint)children.Length, children, 0));
        }
        finally
        {
            foreach (IntPtr item in fullItems) Marshal.FreeCoTaskMem(item);
            if (folder != IntPtr.Zero) Marshal.FreeCoTaskMem(folder);
        }
    }

    private static string ReadPath(IShellItem item)
    {
        IntPtr pointer = IntPtr.Zero;
        try
        {
            item.GetDisplayName(0x80058000, out pointer); // SIGDN_FILESYSPATH
            var value = Marshal.PtrToStringUni(pointer);
            return File.Exists(value) || Directory.Exists(value) ? value : null;
        }
        catch (COMException) { return null; }
        finally
        {
            if (pointer != IntPtr.Zero) Marshal.FreeCoTaskMem(pointer);
            Marshal.ReleaseComObject(item);
        }
    }

    private static List<string> ReadItems(IShellItemArray items)
    {
        var paths = new List<string>();
        if (items == null) return paths;
        try
        {
            uint count;
            items.GetCount(out count);
            for (uint i = 0; i < count; i++)
            {
                IShellItem item;
                items.GetItemAt(i, out item);
                var value = ReadPath(item);
                if (value != null && !paths.Contains(value)) paths.Add(value);
            }
            return paths;
        }
        finally { Marshal.ReleaseComObject(items); }
    }

    [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
    public sealed class PickerEvents : IFileDialogEvents, IFileDialogControlEvents
    {
        private readonly IFileOpenDialog dialog;
        public List<string> Paths { get; private set; }
        internal PickerEvents(IFileOpenDialog dialog) { this.dialog = dialog; }

        public int OnButtonClicked(IFileDialogCustomize sender, uint control)
        {
            if (control != SelectItems) return 0;
            try
            {
                var paths = new List<string>();
                try
                {
                    IShellItemArray selected;
                    dialog.GetSelectedItems(out selected);
                    paths = ReadItems(selected);
                }
                catch (COMException) { }
                if (paths.Count != 0)
                {
                    Paths = paths;
                    dialog.Close(0);
                }
            }
            catch (COMException) { }
            return 0;
        }
        public int OnFileOk(IFileOpenDialog sender) { return 0; }
        public int OnFolderChanging(IFileOpenDialog sender, IShellItem folder) { return 0; }
        public int OnFolderChange(IFileOpenDialog sender) { return 0; }
        public int OnSelectionChange(IFileOpenDialog sender) { return 0; }
        public int OnShareViolation(IFileOpenDialog sender, IShellItem item, out uint response) { response = 0; return 0; }
        public int OnTypeChange(IFileOpenDialog sender) { return 0; }
        public int OnOverwrite(IFileOpenDialog sender, IShellItem item, out uint response) { response = 0; return 0; }
        public int OnItemSelected(IFileDialogCustomize sender, uint control, uint item) { return 0; }
        public int OnCheckButtonToggled(IFileDialogCustomize sender, uint control, bool value) { return 0; }
        public int OnControlActivating(IFileDialogCustomize sender, uint control) { return 0; }
    }

    [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")]
    private class FileOpenDialog { }

    // COM vtable declarations follow the Windows SDK's IFileOpenDialog layout,
    // including inherited methods that are unused by this picker.
    [ComImport, Guid("D57C7288-D4AD-4768-BE02-9D969532D960"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IFileOpenDialog
    {
        [PreserveSig] int Show(IntPtr owner);
        void SetFileTypes(uint count, IntPtr specs);
        void SetFileTypeIndex(uint index);
        void GetFileTypeIndex(out uint index);
        void Advise(IFileDialogEvents events, out uint cookie);
        void Unadvise(uint cookie);
        void SetOptions(uint options);
        void GetOptions(out uint options);
        void SetDefaultFolder(IShellItem item);
        void SetFolder(IShellItem item);
        void GetFolder(out IShellItem item);
        void GetCurrentSelection(out IShellItem item);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string value);
        void GetFileName(out IntPtr value);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string value);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string value);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string value);
        void GetResult(out IShellItem item);
        void AddPlace(IShellItem item, uint alignment);
        void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string value);
        void Close(int result);
        void SetClientGuid(ref Guid guid);
        void ClearClientData();
        void SetFilter(IntPtr filter);
        void GetResults(out IShellItemArray items);
        void GetSelectedItems(out IShellItemArray items);
    }

    [ComImport, Guid("8016B7B3-3D49-4504-A0AA-2A37494E606F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IFileDialogCustomize
    {
        void EnableOpenDropDown(uint control);
        void AddMenu(uint control, [MarshalAs(UnmanagedType.LPWStr)] string label);
        void AddPushButton(uint control, [MarshalAs(UnmanagedType.LPWStr)] string label);
    }

    [ComImport, Guid("973510DB-7D7F-452B-8975-74A85828D354"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IFileDialogEvents
    {
        [PreserveSig] int OnFileOk(IFileOpenDialog sender);
        [PreserveSig] int OnFolderChanging(IFileOpenDialog sender, IShellItem folder);
        [PreserveSig] int OnFolderChange(IFileOpenDialog sender);
        [PreserveSig] int OnSelectionChange(IFileOpenDialog sender);
        [PreserveSig] int OnShareViolation(IFileOpenDialog sender, IShellItem item, out uint response);
        [PreserveSig] int OnTypeChange(IFileOpenDialog sender);
        [PreserveSig] int OnOverwrite(IFileOpenDialog sender, IShellItem item, out uint response);
    }

    [ComImport, Guid("36116642-D713-4B97-9B83-7484A9D00433"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IFileDialogControlEvents
    {
        [PreserveSig] int OnItemSelected(IFileDialogCustomize sender, uint control, uint item);
        [PreserveSig] int OnButtonClicked(IFileDialogCustomize sender, uint control);
        [PreserveSig] int OnCheckButtonToggled(IFileDialogCustomize sender, uint control, [MarshalAs(UnmanagedType.Bool)] bool value);
        [PreserveSig] int OnControlActivating(IFileDialogCustomize sender, uint control);
    }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IShellItem
    {
        void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr value);
        void GetParent(out IShellItem item);
        void GetDisplayName(uint type, out IntPtr value);
    }

    [ComImport, Guid("B63EA76D-1F85-456F-A19C-48159EFA858B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IShellItemArray
    {
        void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr value);
        void GetPropertyStore(uint flags, ref Guid iid, out IntPtr value);
        void GetPropertyDescriptionList(IntPtr key, ref Guid iid, out IntPtr value);
        void GetAttributes(uint flags, uint mask, out uint attributes);
        void GetCount(out uint count);
        void GetItemAt(uint index, out IShellItem item);
    }
}
