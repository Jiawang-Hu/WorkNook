using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

internal static class UpdateInstaller
{
    internal sealed class Request
    {
        public int pid { get; set; }
        public string installation { get; set; }
        public string stage { get; set; }
        public string candidate { get; set; }
        public string signer { get; set; }
        public string version { get; set; }
    }
    private static bool Same(string a, string b) { return String.Equals(a, b, StringComparison.OrdinalIgnoreCase); }
    private static string FullDirectory(string value)
    {
        string path = Path.GetFullPath(value).TrimEnd(Path.DirectorySeparatorChar);
        if (!Directory.Exists(path) || (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) throw new IOException();
        return path;
    }
    private static void VerifyCatalog(string folder, string signer)
    {
        string program = @"[Console]::InputEncoding=[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false)
            $ErrorActionPreference='Stop'; $d=[Console]::In.ReadToEnd() | ConvertFrom-Json
            $cat=Join-Path $d.folder 'WorkNook.cat'; $exe=Join-Path $d.folder 'WorkNook.exe'
            $s=Get-AuthenticodeSignature -LiteralPath $exe; $c=Get-AuthenticodeSignature -LiteralPath $cat
            if ($s.Status -ne 'Valid' -or $c.Status -ne 'Valid' -or $s.SignerCertificate.Thumbprint -ne $d.signer -or $c.SignerCertificate.Thumbprint -ne $d.signer) {throw 'Signature'}
            $r=Test-FileCatalog -Path $d.folder -CatalogFilePath $cat -FilesToSkip 'WorkNook.cat' -Detailed
            if ($r.Status -ne 'Valid' -or $r.HashAlgorithm -ne 'SHA256') {throw 'Catalog'}
            'Valid'";
        string encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(program));
        var info = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoProfile -NonInteractive -EncodedCommand " + encoded)
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true,
            StandardOutputEncoding = new UTF8Encoding(false)
        };
        using (var process = Process.Start(info))
        {
            process.StandardInput.Write(new JavaScriptSerializer().Serialize(new { folder = folder, signer = signer }));
            process.StandardInput.Close();
            if (!process.WaitForExit(120000)) { process.Kill(); throw new IOException(); }
            if (process.ExitCode != 0 || process.StandardOutput.ReadToEnd().Trim() != "Valid") throw new IOException();
        }
    }
    private static void MoveDirectory(string from, string to)
    {
        for (int i = 0; ; i++)
        {
            try { Directory.Move(from, to); return; }
            catch (IOException) { if (i >= 40) throw; Thread.Sleep(250); }
        }
    }
    private static void Launch(string installation, string arguments)
    {
        var info = new ProcessStartInfo(Path.Combine(installation, "WorkNook.exe"), arguments)
        { UseShellExecute = true, WorkingDirectory = installation };
        using (var process = Process.Start(info))
        {
            if (process == null || process.WaitForExit(2000)) throw new IOException();
        }
    }
    internal static void Run(Request request)
    {
        if (request == null || request.pid <= 0 || !Regex.IsMatch(request.signer ?? "", "^[A-Fa-f0-9]{40}$")) throw new ArgumentException();
        string installed = FullDirectory(request.installation), stage = FullDirectory(request.stage), candidate = FullDirectory(request.candidate);
        Guid guid;
        string stageName = Path.GetFileName(stage);
        if (!stageName.StartsWith(".WorkNook-update-", StringComparison.Ordinal) || !Guid.TryParse(stageName.Substring(17), out guid) ||
            !Same(Path.GetDirectoryName(installed), Path.GetDirectoryName(stage)) || !Same(Path.GetDirectoryName(candidate), stage) ||
            !Regex.IsMatch(Path.GetFileName(candidate), "^WorkNook-win-x64(?:-[a-z0-9-]+)?$", RegexOptions.IgnoreCase) ||
            !Same(Assembly.GetExecutingAssembly().Location, Path.Combine(stage, "UpdateHelper.exe"))) throw new ArgumentException();
        string original = Path.Combine(installed, "WorkNook.exe"), newExe = Path.Combine(candidate, "WorkNook.exe");
        using (var parent = Process.GetProcessById(request.pid))
        {
            if (!Same(parent.MainModule.FileName, original)) throw new ArgumentException();
            Version next, current, actual;
            if (!Version.TryParse(request.version, out next) || !Version.TryParse(FileVersionInfo.GetVersionInfo(original).ProductVersion, out current) ||
                !Version.TryParse(FileVersionInfo.GetVersionInfo(newExe).ProductVersion, out actual) || next != actual || next <= current) throw new ArgumentException();
            VerifyCatalog(installed, request.signer);
            VerifyCatalog(candidate, request.signer);
            Console.WriteLine("READY");
            Console.Out.Flush();
            if (!parent.WaitForExit(90000)) throw new IOException("原程序尚未退出");
        }
        string backup = Path.Combine(stage, "previous");
        bool movedOld = false, movedNew = false;
        try
        {
            MoveDirectory(installed, backup); movedOld = true;
            MoveDirectory(candidate, installed); movedNew = true;
            File.WriteAllText(Path.Combine(stage, "installed.ok"), installed, new UTF8Encoding(false));
            Launch(installed, "--worknook-update-complete=\"" + stage + "\"");
        }
        catch
        {
            try
            {
                if (movedNew) MoveDirectory(installed, candidate);
                if (movedOld) MoveDirectory(backup, installed);
                Launch(installed, "--worknook-update-failed");
            }
            catch
            {
                System.Windows.Forms.MessageBox.Show("更新未完成。原版资料保留在：\n" + (Directory.Exists(backup) ? backup : installed), "WorkNook 更新");
            }
        }
    }
}
