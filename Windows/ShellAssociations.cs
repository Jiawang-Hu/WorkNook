using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

// Use Windows' registered association handlers, including packaged apps. Never
// alter the user's default applications; invocation applies to this selection.
internal static class ShellAssociations
{
    internal sealed class ApplicationChoice
    {
        public string id { get; set; }
        public string name { get; set; }
        public bool preferred { get; set; }
    }
    internal sealed class OpenRequest
    {
        public string id { get; set; }
        public string[] files { get; set; }
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SHAssocEnumHandlers(string extension, uint filter, out IEnumAssocHandlers handlers);
    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
    private static extern int AssocQueryString(uint flags, uint kind, string association, string extra, StringBuilder output, ref uint length);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SHParseDisplayName(string name, IntPtr context, out IntPtr item, uint attributes, out uint result);
    [DllImport("shell32.dll")]
    private static extern IntPtr ILFindLastID(IntPtr item);
    [DllImport("shell32.dll")]
    private static extern int SHCreateDataObject(IntPtr folder, uint count, [MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 1)] IntPtr[] children,
        IntPtr inner, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IDataObject data);

    private static string ReadString(IntPtr value)
    {
        try { return Marshal.PtrToStringUni(value); }
        finally { if (value != IntPtr.Zero) Marshal.FreeCoTaskMem(value); }
    }
    private static string HandlerName(IAssocHandler handler)
    {
        IntPtr name;
        handler.GetName(out name);
        return ReadString(name);
    }
    private static string DefaultExecutable(string extension)
    {
        uint length = 0;
        AssocQueryString(0, 2, extension, null, null, ref length);
        if (length == 0 || length > 32768) return null;
        var result = new StringBuilder((int)length);
        return AssocQueryString(0, 2, extension, null, result, ref length) == 0 ? result.ToString() : null;
    }
    private static IEnumerable<IAssocHandler> Handlers(string extension)
    {
        IEnumAssocHandlers items;
        if (String.IsNullOrEmpty(extension) || SHAssocEnumHandlers(extension, 0, out items) < 0 || items == null) yield break;
        try
        {
            IAssocHandler item;
            uint count;
            while (items.Next(1, out item, out count) == 0 && count == 1 && item != null)
            {
                try { yield return item; }
                finally { Marshal.ReleaseComObject(item); }
            }
        }
        finally { Marshal.ReleaseComObject(items); }
    }
    private static Dictionary<string, ApplicationChoice> Choices(string extension)
    {
        var result = new Dictionary<string, ApplicationChoice>(StringComparer.OrdinalIgnoreCase);
        string preferred = DefaultExecutable(extension);
        foreach (var handler in Handlers(extension))
        {
            try
            {
                string id = HandlerName(handler);
                IntPtr label;
                handler.GetUIName(out label);
                string name = ReadString(label);
                if (!String.IsNullOrWhiteSpace(id) && !String.IsNullOrWhiteSpace(name) && !result.ContainsKey(id))
                    result[id] = new ApplicationChoice { id = id, name = name, preferred = String.Equals(id, preferred, StringComparison.OrdinalIgnoreCase) };
            }
            catch (COMException) { }
        }
        return result;
    }
    internal static ApplicationChoice[] Common(string[] files)
    {
        if (files == null || files.Length == 0) return new ApplicationChoice[0];
        if (files.All(Directory.Exists)) return new[] { new ApplicationChoice { id = "explorer", name = "文件资源管理器", preferred = true } };
        if (!files.All(File.Exists)) return new ApplicationChoice[0];
        Dictionary<string, ApplicationChoice> common = null;
        foreach (string extension in files.Select(Path.GetExtension).Distinct(StringComparer.OrdinalIgnoreCase))
        {
            var choices = Choices(extension);
            if (common == null) common = choices;
            else foreach (string key in common.Keys.ToArray())
            {
                if (!choices.ContainsKey(key)) common.Remove(key);
                else common[key].preferred &= choices[key].preferred;
            }
        }
        return common == null ? new ApplicationChoice[0] : common.Values.OrderByDescending(item => item.preferred).ThenBy(item => item.name).ToArray();
    }

    private static IntPtr Parse(string path)
    {
        IntPtr item;
        uint flags;
        Marshal.ThrowExceptionForHR(SHParseDisplayName(path, IntPtr.Zero, out item, 0, out flags));
        return item;
    }
    private static bool Invoke(IAssocHandler handler, string[] files)
    {
        IntPtr folder = IntPtr.Zero;
        var items = new List<IntPtr>();
        IDataObject data = null;
        try
        {
            folder = Parse(Path.GetDirectoryName(files[0]));
            foreach (string file in files) items.Add(Parse(file));
            var children = items.Select(ILFindLastID).ToArray();
            Guid iid = typeof(IDataObject).GUID;
            Marshal.ThrowExceptionForHR(SHCreateDataObject(folder, (uint)children.Length, children, IntPtr.Zero, ref iid, out data));
            if (files.Length == 1) { handler.Invoke(data); return true; }
            IAssocHandlerInvoker invoker;
            handler.CreateInvoker(data, out invoker);
            try
            {
                if (invoker.SupportsSelection() != 0) return false;
                invoker.Invoke();
                return true;
            }
            finally { Marshal.ReleaseComObject(invoker); }
        }
        finally
        {
            if (data != null) Marshal.ReleaseComObject(data);
            foreach (IntPtr item in items) Marshal.FreeCoTaskMem(item);
            if (folder != IntPtr.Zero) Marshal.FreeCoTaskMem(folder);
        }
    }
    private static bool OpenHandler(string id, string[] files)
    {
        foreach (var handler in Handlers(Path.GetExtension(files[0])))
        {
            if (String.Equals(id, HandlerName(handler), StringComparison.OrdinalIgnoreCase)) return Invoke(handler, files);
        }
        return false;
    }
    internal static void Open(OpenRequest request)
    {
        if (request == null || request.files == null || !Common(request.files).Any(item => item.id.Equals(request.id, StringComparison.OrdinalIgnoreCase)))
            throw new ArgumentException();
        if (request.id == "explorer")
        {
            foreach (string file in request.files) System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(file) { UseShellExecute = true });
            return;
        }
        if (OpenHandler(request.id, request.files)) return;
        foreach (string file in request.files) if (!OpenHandler(request.id, new[] { file })) throw new InvalidOperationException();
    }

    [ComImport, Guid("F04061AC-1659-4A3F-A954-775AA57FC083"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAssocHandler
    {
        void GetName(out IntPtr name);
        void GetUIName(out IntPtr name);
        void GetIconLocation(out IntPtr location, out int index);
        [PreserveSig] int IsRecommended();
        void MakeDefault([MarshalAs(UnmanagedType.LPWStr)] string description);
        void Invoke(IDataObject data);
        void CreateInvoker(IDataObject data, out IAssocHandlerInvoker invoker);
    }
    [ComImport, Guid("92218CAB-ECAA-4335-8133-807FD234C2EE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAssocHandlerInvoker
    {
        [PreserveSig] int SupportsSelection();
        void Invoke();
    }
    [ComImport, Guid("973810AE-9599-4B88-9E4D-6EE98C9552DA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IEnumAssocHandlers
    {
        [PreserveSig] int Next(uint count, out IAssocHandler handler, out uint fetched);
    }
}
