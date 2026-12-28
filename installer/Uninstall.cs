using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Management;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

static class UninstallProgram
{
    private const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\ClassicStrap";

    [STAThread]
    private static int Main(string[] args)
    {
        bool cleanup = false, keepData = false, interactive = false, silent = false;
        string cleanupDir = null, mode = null;
        for (int i = 0; i < args.Length; i++)
        {
            string a = args[i] ?? "";
            string al = a.ToLowerInvariant();
            if (al == "/cleanup")
            {
                cleanup = true;
                if (i + 1 < args.Length) cleanupDir = args[++i];
                if (i + 1 < args.Length) mode = args[++i];
            }
            else if (al == "/interactive") interactive = true;
            else if (al == "/s" || al == "/silent") silent = true;
            else if (al == "/keepdata") keepData = true;
        }
        if (cleanup) return Cleanup(cleanupDir, mode == "all", interactive);
        return Uninstall(silent, keepData);
    }

    // ------------------------------------------------------------------ helpers

    private static string ReadProtocolCommand(string proto)
    {
        using (RegistryKey k = Registry.CurrentUser.OpenSubKey(@"Software\Classes\" + proto + @"\shell\open\command"))
        {
            if (k == null) return null;
            object v = k.GetValue("");
            return v == null ? null : v.ToString();
        }
    }

    private static void WriteProtocolCommand(string proto, string value)
    {
        using (RegistryKey k = Registry.CurrentUser.CreateSubKey(@"Software\Classes\" + proto + @"\shell\open\command"))
        {
            if (string.IsNullOrEmpty(value))
            {
                try { if (k.GetValue("") != null) k.DeleteValue(""); }
                catch { }
            }
            else k.SetValue("", value, RegistryValueKind.String);
        }
    }

    private static void StopProcessesFrom(string dir)
    {
        string prefix = dir.TrimEnd('\\') + "\\";
        try
        {
            using (ManagementObjectSearcher searcher = new ManagementObjectSearcher(
                "SELECT ProcessId, Name, ExecutablePath FROM Win32_Process WHERE Name='node.exe' OR Name='ClassicStrap.exe'"))
            {
                foreach (ManagementObject mo in searcher.Get())
                {
                    try
                    {
                        string exe = mo["ExecutablePath"] as string;
                        if (string.IsNullOrEmpty(exe)) continue;
                        if (!exe.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) continue;
                        int pid = Convert.ToInt32(mo["ProcessId"]);
                        if (pid == Process.GetCurrentProcess().Id) continue;
                        Process p = Process.GetProcessById(pid);
                        p.Kill();
                        p.WaitForExit(3000);
                    }
                    catch { }
                    finally { mo.Dispose(); }
                }
            }
        }
        catch { }
    }

    private static void StopProcessesUnder(string dir)
    {
        string prefix = dir.TrimEnd('\\') + "\\";
        try
        {
            using (ManagementObjectSearcher searcher = new ManagementObjectSearcher(
                "SELECT ProcessId, Name, ExecutablePath FROM Win32_Process"))
            {
                foreach (ManagementObject mo in searcher.Get())
                {
                    try
                    {
                        string exe = mo["ExecutablePath"] as string;
                        if (string.IsNullOrEmpty(exe)) continue;
                        if (!exe.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) continue;
                        int pid = Convert.ToInt32(mo["ProcessId"]);
                        if (pid == Process.GetCurrentProcess().Id) continue;
                        Process p = Process.GetProcessById(pid);
                        p.Kill();
                        p.WaitForExit(3000);
                    }
                    catch { }
                    finally { mo.Dispose(); }
                }
            }
        }
        catch { }
    }

    private static string ReadShortcutTarget(string lnkPath)
    {
        Type shellType = Type.GetTypeFromProgID("WScript.Shell");
        object shell = Activator.CreateInstance(shellType);
        try
        {
            object lnk = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
            object target = lnk.GetType().InvokeMember("TargetPath", BindingFlags.GetProperty, null, lnk, null);
            Marshal.FinalReleaseComObject(lnk);
            return target == null ? null : target.ToString();
        }
        finally
        {
            Marshal.FinalReleaseComObject(shell);
        }
    }

    private static void RemoveShortcuts(string dir)
    {
        string prefix = dir.TrimEnd('\\') + "\\";
        try
        {
            string lnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "ClassicStrap.lnk");
            if (File.Exists(lnk))
            {
                string target = ReadShortcutTarget(lnk);
                if (!string.IsNullOrEmpty(target) && target.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                    File.Delete(lnk);
            }
        }
        catch { }
        try
        {
            string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "ClassicStrap");
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
        }
        catch { }
    }

    private static string GetBackupCommand(Dictionary<string, object> protos, string proto)
    {
        if (protos == null || !protos.ContainsKey(proto)) return null;
        Dictionary<string, object> entry = protos[proto] as Dictionary<string, object>;
        if (entry == null || !entry.ContainsKey("command")) return null;
        object v = entry["command"];
        return v == null ? null : v.ToString();
    }

    private static void RestoreOneHandler(string proto, string oldCommand)
    {
        try
        {
            string cur = ReadProtocolCommand(proto);
            if (cur == null) return;
            // Only revert handlers that still point to ClassicStrap, never someone else's handler.
            if (cur.IndexOf("ClassicStrap.exe", StringComparison.OrdinalIgnoreCase) < 0) return;
            WriteProtocolCommand(proto, string.IsNullOrEmpty(oldCommand) ? null : oldCommand);
        }
        catch { }
    }

    private static void RestoreHandler(string dir)
    {
        string backup = Path.Combine(Path.Combine(dir, "classicstrap-data"), "handler-backup.json");
        if (!File.Exists(backup)) return;
        Dictionary<string, object> protos = null;
        try
        {
            JavaScriptSerializer ser = new JavaScriptSerializer();
            Dictionary<string, object> root = ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(backup, Encoding.UTF8));
            if (root != null && root.ContainsKey("protocols")) protos = root["protocols"] as Dictionary<string, object>;
        }
        catch { }
        if (protos != null)
        {
            RestoreOneHandler("roblox-player", GetBackupCommand(protos, "roblox-player"));
            RestoreOneHandler("roblox", GetBackupCommand(protos, "roblox"));
        }
        // The backup was consumed; removing it lets a future install back up the current handler again.
        try { File.Delete(backup); } catch { }
    }

    // ------------------------------------------------------------------ main flow

    private static int Uninstall(bool silent, bool keepData)
    {
        string exe = Application.ExecutablePath;
        string dir = Path.GetDirectoryName(exe);

        if (!silent)
        {
            DialogResult r = MessageBox.Show(
                "Удалить ClassicStrap?\r\n\r\n" +
                "«Да» — удалить программу и все данные: настройки, библиотеку, бэкапы и скачанную копию клиента Roblox (запущенный из неё Roblox будет закрыт).\r\n" +
                "«Нет» — удалить только программу, сохранив настройки и библиотеку.\r\n" +
                "«Отмена» — не удалять.",
                "Удаление ClassicStrap", MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button3);
            if (r == DialogResult.Cancel) return 0;
            keepData = (r == DialogResult.No);
        }

        StopProcessesFrom(dir);
        RestoreHandler(dir);
        RemoveShortcuts(dir);
        try { Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false); } catch { }

        try
        {
            string temp = Path.Combine(Path.GetTempPath(), "ClassicStrap-uninstall-" + Process.GetCurrentProcess().Id + ".exe");
            File.Copy(exe, temp, true);
            string a = "/CLEANUP \"" + dir + "\" " + (keepData ? "keep" : "all") + (silent ? "" : " /INTERACTIVE");
            ProcessStartInfo psi = new ProcessStartInfo(temp, a);
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.WorkingDirectory = Path.GetTempPath();
            Process.Start(psi);
            return 0;
        }
        catch (Exception ex)
        {
            if (!silent)
                MessageBox.Show("Не удалось запустить удаление файлов:\r\n" + ex.Message, "ClassicStrap", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    private static void DeleteFileWithRetry(string path, int attempts, ref string errors)
    {
        if (!File.Exists(path)) return;
        for (int i = 0; i < attempts; i++)
        {
            try
            {
                if (!File.Exists(path)) return;
                File.SetAttributes(path, FileAttributes.Normal);
                File.Delete(path);
                return;
            }
            catch { Thread.Sleep(250); }
        }
        if (File.Exists(path)) errors += path + "\r\n";
    }

    private static void DeleteDirWithRetry(string path, int attempts, ref string errors)
    {
        if (!Directory.Exists(path)) return;
        for (int i = 0; i < attempts; i++)
        {
            try
            {
                if (!Directory.Exists(path)) return;
                Directory.Delete(path, true);
                return;
            }
            catch { Thread.Sleep(250); }
        }
        if (Directory.Exists(path)) errors += path + "\r\n";
    }

    private static void RemoveEmptySubdirs(string root)
    {
        try
        {
            foreach (string sub in Directory.GetDirectories(root))
            {
                if (string.Equals(Path.GetFileName(sub), "classicstrap-data", StringComparison.OrdinalIgnoreCase)) continue;
                RemoveEmptySubdirs(sub);
                try
                {
                    if (Directory.GetFileSystemEntries(sub).Length == 0) Directory.Delete(sub, false);
                }
                catch { }
            }
        }
        catch { }
    }

    private static int Cleanup(string dir, bool removeAll, bool interactive)
    {
        string errors = "";
        try
        {
            if (string.IsNullOrEmpty(dir)) { dir = Path.GetDirectoryName(Application.ExecutablePath); }
            dir = dir.TrimEnd('\\');

            // Let the original Uninstall.exe process finish and release its file lock.
            Thread.Sleep(700);

            if (removeAll)
            {
                // The user chose to remove everything, so close Roblox / helpers running from
                // ClassicStrap's own copy of the client before deleting that copy.
                string mirror = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ClassicStrap");
                if (mirror.Length > 3)
                {
                    StopProcessesUnder(mirror);
                    Thread.Sleep(250);
                    StopProcessesUnder(mirror);
                    Thread.Sleep(250);
                    DeleteDirWithRetry(mirror, 24, ref errors);
                }
            }

            // Delete only what ClassicStrap itself put into the folder. If the user picked a custom
            // folder that already had other files in it, those files are left untouched.
            if (dir.Length > 3 && Directory.Exists(dir))
            {
                string manifest = Path.Combine(dir, "manifest.txt");
                List<string> files = new List<string>();
                if (File.Exists(manifest))
                {
                    foreach (string line in File.ReadAllLines(manifest, Encoding.UTF8))
                    {
                        string rel = (line ?? "").Trim();
                        if (rel.Length > 0) files.Add(rel);
                    }
                }
                else
                {
                    string[] known = new string[] {
                        "ClassicStrap.exe", "node.exe", "server.js", "index.html", "classicstrap-registry.ps1",
                        "LICENSE-node.txt", "Uninstall.exe", "manifest.txt",
                        "assets\\classicstrap.ico", "assets\\icon-256.png", "assets\\icon-512.png", "assets\\icon.svg",
                        "fonts\\source-sans-3-cyrillic-ext.woff2", "fonts\\source-sans-3-cyrillic.woff2",
                        "fonts\\source-sans-3-latin-ext.woff2", "fonts\\source-sans-3-latin.woff2"
                    };
                    files.AddRange(known);
                }

                if (removeAll)
                {
                    string data = Path.Combine(dir, "classicstrap-data");
                    if (Directory.Exists(data)) DeleteDirWithRetry(data, 24, ref errors);
                }

                string prefix = dir + "\\";
                foreach (string rel in files)
                {
                    string full = Path.GetFullPath(Path.Combine(dir, rel.Replace('/', '\\')));
                    if (!full.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) continue;
                    // Give Uninstall.exe itself a little longer to unlock.
                    if (string.Equals(Path.GetFileName(full), "Uninstall.exe", StringComparison.OrdinalIgnoreCase))
                        DeleteFileWithRetry(full, 40, ref errors);
                    else
                        DeleteFileWithRetry(full, 8, ref errors);
                }
                DeleteFileWithRetry(manifest, 8, ref errors);
                RemoveEmptySubdirs(dir);
                try
                {
                    if (Directory.Exists(dir) && Directory.GetFileSystemEntries(dir).Length == 0) Directory.Delete(dir, false);
                }
                catch { }
            }
        }
        catch (Exception ex)
        {
            errors += ex.Message + "\r\n";
        }

        // Delete this temporary cleanup copy after it exits.
        try
        {
            string self = Application.ExecutablePath;
            ProcessStartInfo psi = new ProcessStartInfo("cmd.exe", "/c ping -n 2 127.0.0.1 >nul & del /f /q \"" + self + "\"");
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            Process.Start(psi);
        }
        catch { }

        if (interactive)
        {
            string msg = "ClassicStrap удалён.";
            if (errors.Length > 0)
                msg += "\r\n\r\nНекоторые файлы удалить не удалось (возможно, они используются):\r\n" + errors.Trim();
            MessageBox.Show(msg, "ClassicStrap", MessageBoxButtons.OK, errors.Length > 0 ? MessageBoxIcon.Warning : MessageBoxIcon.Information);
        }
        return errors.Length > 0 ? 1 : 0;
    }
}
