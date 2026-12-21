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
        public string catalogDigest { get; set; }
        public string version { get; set; }
    }
    private static bool Same(string a, string b) { return String.Equals(a, b, StringComparison.OrdinalIgnoreCase); }
    private static string FullDirectory(string value)
    {
        string path = Path.GetFullPath(value).TrimEnd(Path.DirectorySeparatorChar);
        if (!Directory.Exists(path) || (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) throw new IOException();
        return path;
    }
    private static void VerifyFiles(string folder, string catalog, string digest)
    {
        string program = @"$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
            $d=$env:WORKNOOK_CATALOG_REQUEST | ConvertFrom-Json
            if ((Get-FileHash -LiteralPath $d.catalog -Algorithm SHA256).Hash -ne $d.digest) {throw 'Digest'}
            $r=Test-FileCatalog -Path $d.folder -CatalogFilePath $d.catalog -Detailed
            if ($r.Status -ne 'Valid' -or $r.HashAlgorithm -ne 'SHA256') {throw 'Catalog'}
            'Valid'";
        string encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(program));
        var info = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoProfile -NonInteractive -EncodedCommand " + encoded)
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true,
            RedirectStandardError = true, StandardOutputEncoding = new UTF8Encoding(false), StandardErrorEncoding = new UTF8Encoding(false)
        };
        info.EnvironmentVariables.Remove("PSModulePath");
        info.EnvironmentVariables["WORKNOOK_CATALOG_REQUEST"] = new JavaScriptSerializer().Serialize(new { folder = folder, catalog = catalog, digest = digest });
        using (var process = Process.Start(info))
        {
            var output = process.StandardOutput.ReadToEndAsync();
            var errors = process.StandardError.ReadToEndAsync();
            if (!process.WaitForExit(120000)) { process.Kill(); throw new IOException("更新包文件校验超时"); }
            errors.Wait();
            if (process.ExitCode != 0 || output.Result.Trim() != "Valid") throw new IOException("更新包文件目录校验失败");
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
        { UseShellExecute = false, WorkingDirectory = installation };
        using (var process = Process.Start(info))
        {
            if (process == null || process.WaitForExit(2000)) throw new IOException();
        }
    }
    private static Version ProductVersion(string executable)
    {
        var info = FileVersionInfo.GetVersionInfo(executable);
        return new Version(info.ProductMajorPart, info.ProductMinorPart, info.ProductBuildPart, info.ProductPrivatePart);
    }
    internal static bool IsUpgrade(string version, Version current, Version candidate)
    {
        Version release;
        if (!Version.TryParse(version, out release) || release.Build < 0 || release.Revision >= 0) return false;
        var next = new Version(release.Major, release.Minor, release.Build, 0);
        return next == candidate && next > current;
    }
    internal static void Run(Request request, TextWriter output)
    {
        if (request == null || request.pid <= 0 || !Regex.IsMatch(request.catalogDigest ?? "", "^[A-Fa-f0-9]{64}$")) throw new InvalidDataException("更新请求信息无效");
        string installed = FullDirectory(request.installation), stage = FullDirectory(request.stage), candidate = FullDirectory(request.candidate);
        Guid guid;
        string stageName = Path.GetFileName(stage);
        if (!stageName.StartsWith(".WorkNook-update-", StringComparison.Ordinal) || !Guid.TryParse(stageName.Substring(17), out guid) ||
            !Same(Path.GetDirectoryName(installed), Path.GetDirectoryName(stage)) || !Same(Path.GetDirectoryName(candidate), stage) ||
            !Regex.IsMatch(Path.GetFileName(candidate), "^WorkNook-win-x64(?:-[a-z0-9-]+)?$", RegexOptions.IgnoreCase) ||
            !Same(Assembly.GetExecutingAssembly().Location, Path.Combine(stage, "UpdateHelper.exe"))) throw new InvalidDataException("更新安装目录结构无效");
        string original = Path.Combine(installed, "WorkNook.exe"), newExe = Path.Combine(candidate, "WorkNook.exe");
        using (var parent = Process.GetProcessById(request.pid))
        {
            if (!Same(parent.MainModule.FileName, original)) throw new InvalidDataException("当前 WorkNook 进程与安装目录不匹配");
            if (!IsUpgrade(request.version, ProductVersion(original), ProductVersion(newExe))) throw new InvalidDataException("更新包版本与当前程序不匹配");
            VerifyFiles(candidate, Path.Combine(stage, "candidate.cat"), request.catalogDigest);
            output.WriteLine("READY");
            output.Flush();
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
            try { File.Delete(Path.Combine(stage, "installed.ok")); } catch (IOException) { }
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
