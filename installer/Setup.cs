using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Management;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

static class SetupProgram
{
    public const string AppName = "ClassicStrap";
    public const string Version = "1.0.1";
    public const string RepoUrl = "https://github.com/cutedog142-dot/ClassicStrap";
    public const string ResourceName = "ClassicStrap.payload.zip";

    [STAThread]
    private static int Main(string[] args)
    {
        SetupOptions opt = SetupOptions.Parse(args);
        if (!string.IsNullOrEmpty(opt.LogPath))
        {
            try { File.WriteAllText(opt.LogPath, "", new UTF8Encoding(false)); }
            catch { opt.LogPath = null; }
        }
        InstallerCore.LogPath = opt.LogPath;

        if (opt.Silent)
        {
            try
            {
                InstallerCore.Install(opt, null);
                if (!opt.NoLaunch)
                {
                    try { Process.Start(Path.Combine(opt.EffectiveDir, "ClassicStrap.exe")); }
                    catch { }
                }
                return 0;
            }
            catch (Exception ex)
            {
                InstallerCore.Log("ERROR: " + ex);
                return 1;
            }
        }

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new SetupForm(opt));
        return 0;
    }
}

class SetupOptions
{
    public bool Silent;
    public bool NoDesktop;
    public bool NoStartMenu;
    public bool NoRegister;
    public bool NoLaunch;
    public string Dir;
    public string LogPath;

    public static string DefaultDir
    {
        get
        {
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\ClassicStrap");
        }
    }

    public string EffectiveDir
    {
        get { return NormalizeDir(string.IsNullOrEmpty(Dir) ? DefaultDir : Dir); }
    }

    public static string NormalizeDir(string raw)
    {
        string dir = Environment.ExpandEnvironmentVariables((raw ?? "").Trim().Trim('"'));
        if (dir.Length == 0) dir = DefaultDir;
        dir = Path.GetFullPath(dir);
        if (dir.Length > 3) dir = dir.TrimEnd('\\');
        return dir;
    }

    public static SetupOptions Parse(string[] args)
    {
        SetupOptions opt = new SetupOptions();
        for (int i = 0; i < args.Length; i++)
        {
            string a = args[i] ?? "";
            string al = a.ToLowerInvariant();
            if (al == "/s" || al == "/silent" || al == "-s" || al == "--silent") opt.Silent = true;
            else if (al == "/nodesktop" || al == "--nodesktop") opt.NoDesktop = true;
            else if (al == "/nostartmenu" || al == "--nostartmenu") opt.NoStartMenu = true;
            else if (al == "/noregister" || al == "--noregister") opt.NoRegister = true;
            else if (al == "/nolaunch" || al == "--nolaunch") opt.NoLaunch = true;
            else if (al.StartsWith("/dir=")) opt.Dir = a.Substring(5).Trim('"');
            else if (al == "/dir" && i + 1 < args.Length) opt.Dir = args[++i];
            else if (al.StartsWith("/log=")) opt.LogPath = a.Substring(5).Trim('"');
        }
        return opt;
    }
}

static class InstallerCore
{
    public static string LogPath;

    public static void Log(string message)
    {
        if (string.IsNullOrEmpty(LogPath)) return;
        try
        {
            File.AppendAllText(LogPath, DateTime.Now.ToString("HH:mm:ss") + " " + message + "\r\n", new UTF8Encoding(false));
        }
        catch { }
    }

    private static void Report(Action<int, string> progress, int pct, string status)
    {
        Log(pct + "% " + status);
        if (progress != null) progress(pct, status);
    }

    private static string JsonStr(string s)
    {
        if (s == null) return "null";
        StringBuilder sb = new StringBuilder("\"");
        foreach (char c in s)
        {
            if (c == '\\') sb.Append("\\\\");
            else if (c == '"') sb.Append("\\\"");
            else if (c == '\n') sb.Append("\\n");
            else if (c == '\r') sb.Append("\\r");
            else if (c == '\t') sb.Append("\\t");
            else if (c < ' ') sb.Append("\\u").Append(((int)c).ToString("x4"));
            else sb.Append(c);
        }
        return sb.Append("\"").ToString();
    }

    private static string ReadProtocolCommand(string proto)
    {
        using (RegistryKey k = Registry.CurrentUser.OpenSubKey(@"Software\Classes\" + proto + @"\shell\open\command"))
        {
            if (k == null) return null;
            object v = k.GetValue("");
            return v == null ? null : v.ToString();
        }
    }

    public static void WriteProtocolCommand(string proto, string value)
    {
        using (RegistryKey k = Registry.CurrentUser.CreateSubKey(@"Software\Classes\" + proto + @"\shell\open\command"))
        {
            if (string.IsNullOrEmpty(value))
            {
                try { if (k.GetValue("") != null) k.DeleteValue(""); }
                catch { }
            }
            else
            {
                k.SetValue("", value, RegistryValueKind.String);
            }
        }
    }

    public static void StopProcessesFrom(string dir)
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
                        Log("Stopping " + exe + " pid=" + pid);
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

    private static void RegisterHandler(string dir)
    {
        string exePath = Path.Combine(dir, "ClassicStrap.exe");
        string dataDir = Path.Combine(dir, "classicstrap-data");
        string backupPath = Path.Combine(dataDir, "handler-backup.json");

        if (!File.Exists(backupPath))
        {
            string curPlayer = ReadProtocolCommand("roblox-player");
            string curRoblox = ReadProtocolCommand("roblox");
            StringBuilder sb = new StringBuilder();
            sb.Append("{\r\n");
            sb.Append("    \"exePath\":  ").Append(JsonStr(exePath)).Append(",\r\n");
            sb.Append("    \"protocols\":  {\r\n");
            sb.Append("        \"roblox-player\":  {\r\n            \"command\":  ").Append(JsonStr(curPlayer)).Append("\r\n        },\r\n");
            sb.Append("        \"roblox\":  {\r\n            \"command\":  ").Append(JsonStr(curRoblox)).Append("\r\n        }\r\n");
            sb.Append("    },\r\n");
            sb.Append("    \"createdAt\":  ").Append(JsonStr(DateTimeOffset.Now.ToString("o", CultureInfo.InvariantCulture))).Append("\r\n");
            sb.Append("}\r\n");
            Directory.CreateDirectory(dataDir);
            File.WriteAllText(backupPath, sb.ToString(), new UTF8Encoding(false));
            Log("Saved previous Roblox handler commands to " + backupPath);
        }

        string cmd = "\"" + exePath + "\" -player \"%1\"";
        WriteProtocolCommand("roblox-player", cmd);
        WriteProtocolCommand("roblox", cmd);
        Log("Registered handler: " + cmd);
    }

    public static void CreateShortcut(string lnkPath, string target, string workDir, string iconPath, string description)
    {
        string parent = Path.GetDirectoryName(lnkPath);
        if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
        Type shellType = Type.GetTypeFromProgID("WScript.Shell");
        object shell = Activator.CreateInstance(shellType);
        try
        {
            object lnk = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
            Type lnkType = lnk.GetType();
            lnkType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, lnk, new object[] { target });
            lnkType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, lnk, new object[] { workDir });
            lnkType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, lnk, new object[] { iconPath + ",0" });
            lnkType.InvokeMember("Description", BindingFlags.SetProperty, null, lnk, new object[] { description });
            lnkType.InvokeMember("Save", BindingFlags.InvokeMethod, null, lnk, null);
            Marshal.FinalReleaseComObject(lnk);
        }
        finally
        {
            Marshal.FinalReleaseComObject(shell);
        }
    }

    public static string StartMenuFolder
    {
        get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "ClassicStrap"); }
    }

    public static string DesktopShortcut
    {
        get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "ClassicStrap.lnk"); }
    }

    private static string ReadOldInstallDir()
    {
        try
        {
            using (RegistryKey k = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\ClassicStrap"))
            {
                if (k == null) return null;
                object v = k.GetValue("InstallLocation");
                return v == null ? null : v.ToString();
            }
        }
        catch { return null; }
    }

    private static void WriteUninstallRegistry(string dir, long totalBytes)
    {
        using (RegistryKey k = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\ClassicStrap"))
        {
            string exePath = Path.Combine(dir, "ClassicStrap.exe");
            k.SetValue("DisplayName", "ClassicStrap", RegistryValueKind.String);
            k.SetValue("DisplayVersion", SetupProgram.Version, RegistryValueKind.String);
            k.SetValue("Publisher", "ClassicStrap", RegistryValueKind.String);
            k.SetValue("Comments", "Классический лаунчер и моды для Roblox", RegistryValueKind.String);
            k.SetValue("DisplayIcon", exePath, RegistryValueKind.String);
            k.SetValue("InstallLocation", dir, RegistryValueKind.String);
            k.SetValue("UninstallString", "\"" + Path.Combine(dir, "Uninstall.exe") + "\"", RegistryValueKind.String);
            k.SetValue("URLInfoAbout", SetupProgram.RepoUrl, RegistryValueKind.String);
            k.SetValue("NoModify", 1, RegistryValueKind.DWord);
            k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            k.SetValue("InstallDate", DateTime.Now.ToString("yyyyMMdd"), RegistryValueKind.String);
            long kb = Math.Max(1, totalBytes / 1024);
            if (kb > int.MaxValue) kb = int.MaxValue;
            k.SetValue("EstimatedSize", (int)kb, RegistryValueKind.DWord);
        }
    }

    public static void Install(SetupOptions opt, Action<int, string> progress)
    {
        string dir = opt.EffectiveDir;
        string root = Path.GetPathRoot(dir);
        if (!string.IsNullOrEmpty(root) && string.Equals(dir.TrimEnd('\\'), root.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
            throw new Exception("Нельзя установить ClassicStrap в корень диска. Выбери папку, например " + SetupOptions.DefaultDir + ".");

        Log("Install " + SetupProgram.AppName + " " + SetupProgram.Version + " -> " + dir);
        Report(progress, 0, "Подготовка…");

        // Fail early with a clear message if the folder is not writable (e.g. Program Files without admin rights).
        try
        {
            Directory.CreateDirectory(dir);
            string probe = Path.Combine(dir, ".cs-write-test-" + Process.GetCurrentProcess().Id);
            File.WriteAllText(probe, "ok");
            File.Delete(probe);
        }
        catch (Exception ex)
        {
            throw new Exception("Нет прав на запись в папку:\n" + dir + "\n\nВыбери папку в профиле пользователя (например, " + SetupOptions.DefaultDir + ") или запусти установщик от имени администратора.\n\n" + ex.Message);
        }

        Report(progress, 2, "Останавливаем запущенный ClassicStrap…");
        StopProcessesFrom(dir);
        string oldDir = ReadOldInstallDir();
        if (!string.IsNullOrEmpty(oldDir))
        {
            string oldNorm = oldDir.TrimEnd('\\');
            if (!string.Equals(oldNorm, dir.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase) && File.Exists(Path.Combine(oldNorm, "manifest.txt")))
                StopProcessesFrom(oldNorm);
        }

        string dirFull = dir.TrimEnd('\\');
        string dirPrefix = dirFull + "\\";
        List<string> manifest = new List<string>();
        long totalBytes = 0;

        using (Stream res = Assembly.GetExecutingAssembly().GetManifestResourceStream(SetupProgram.ResourceName))
        {
            if (res == null) throw new Exception("В установщике повреждён встроенный архив данных.");
            using (ZipArchive zip = new ZipArchive(res, ZipArchiveMode.Read))
            {
                int total = Math.Max(1, zip.Entries.Count);
                int idx = 0;
                foreach (ZipArchiveEntry entry in zip.Entries)
                {
                    idx++;
                    string rel = entry.FullName.Replace('/', '\\').TrimStart('\\');
                    if (rel.Length == 0) continue;
                    string dest = Path.GetFullPath(Path.Combine(dirFull, rel));
                    if (!dest.StartsWith(dirPrefix, StringComparison.OrdinalIgnoreCase))
                        throw new Exception("Некорректный путь во встроенном архиве: " + rel);

                    if (rel.EndsWith("\\") || string.IsNullOrEmpty(entry.Name))
                    {
                        Directory.CreateDirectory(dest);
                        continue;
                    }
                    Directory.CreateDirectory(Path.GetDirectoryName(dest));
                    using (Stream src = entry.Open())
                    using (FileStream dst = new FileStream(dest, FileMode.Create, FileAccess.Write, FileShare.None))
                    {
                        src.CopyTo(dst, 1048576);
                    }
                    totalBytes += new FileInfo(dest).Length;
                    manifest.Add(rel);
                    Report(progress, 4 + (int)(84.0 * idx / total), "Распаковка: " + entry.Name);
                }
            }
        }

        Report(progress, 90, "Записываем список файлов…");
        manifest.Add("manifest.txt");
        manifest.Sort(StringComparer.OrdinalIgnoreCase);
        File.WriteAllLines(Path.Combine(dirFull, "manifest.txt"), manifest.ToArray(), new UTF8Encoding(false));

        string appExe = Path.Combine(dirFull, "ClassicStrap.exe");
        string uninstallExe = Path.Combine(dirFull, "Uninstall.exe");

        if (!opt.NoDesktop)
        {
            Report(progress, 92, "Создаём ярлык на рабочем столе…");
            try { CreateShortcut(InstallerCore.DesktopShortcut, appExe, dirFull, appExe, "ClassicStrap — классический лаунчер Roblox"); }
            catch (Exception ex) { Log("Desktop shortcut failed: " + ex.Message); }
        }
        if (!opt.NoStartMenu)
        {
            Report(progress, 93, "Создаём ярлыки в меню «Пуск»…");
            try
            {
                string folder = InstallerCore.StartMenuFolder;
                CreateShortcut(Path.Combine(folder, "ClassicStrap.lnk"), appExe, dirFull, appExe, "ClassicStrap — классический лаунчер Roblox");
                CreateShortcut(Path.Combine(folder, "Удалить ClassicStrap.lnk"), uninstallExe, dirFull, uninstallExe, "Удалить ClassicStrap");
            }
            catch (Exception ex) { Log("Start menu shortcuts failed: " + ex.Message); }
        }

        if (!opt.NoRegister)
        {
            Report(progress, 95, "Настраиваем обработчик ссылок Roblox…");
            RegisterHandler(dirFull);
        }

        Report(progress, 97, "Регистрируем установку в Windows…");
        WriteUninstallRegistry(dirFull, totalBytes);
        Report(progress, 100, "Готово");
    }
}

class ClassicButton : Button
{
    public bool Primary = true;

    public ClassicButton()
    {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        FlatStyle = FlatStyle.Flat;
        FlatAppearance.BorderSize = 0;
        Font = new Font("Segoe UI", 9F, FontStyle.Bold);
        Cursor = Cursors.Hand;
        TabStop = true;
    }

    private static GraphicsPath RoundRect(Rectangle r, int radius)
    {
        int d = radius * 2;
        GraphicsPath path = new GraphicsPath();
        path.AddArc(r.X, r.Y, d, d, 180, 90);
        path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        Graphics g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        float s = g.DpiX / 96f;
        Rectangle r = new Rectangle(0, 0, Width - 1, Height - 1);
        bool hover = Enabled && ClientRectangle.Contains(PointToClient(Cursor.Position));
        bool down = hover && Control.MouseButtons == MouseButtons.Left;
        Color top, bottom, border, text;

        if (!Enabled)
        {
            top = Color.FromArgb(207, 214, 220);
            bottom = Color.FromArgb(185, 194, 201);
            border = Color.FromArgb(160, 170, 178);
            text = Color.FromArgb(243, 246, 248);
        }
        else if (Primary)
        {
            if (down) { top = Color.FromArgb(24, 170, 94); bottom = Color.FromArgb(12, 142, 76); }
            else if (hover) { top = Color.FromArgb(86, 226, 156); bottom = Color.FromArgb(14, 176, 98); }
            else { top = Color.FromArgb(62, 208, 136); bottom = Color.FromArgb(0, 154, 82); }
            border = Color.FromArgb(0, 112, 58);
            text = Color.White;
        }
        else
        {
            top = hover ? Color.FromArgb(250, 251, 253) : Color.FromArgb(238, 242, 245);
            bottom = hover ? Color.FromArgb(230, 236, 242) : Color.FromArgb(216, 223, 230);
            border = Color.FromArgb(158, 169, 179);
            text = Color.FromArgb(40, 52, 62);
        }

        Rectangle fillRect = down ? new Rectangle(1, 1, Width - 2, Height - 2) : new Rectangle(0, 0, Width, Height);
        using (GraphicsPath path = RoundRect(r, (int)Math.Round(4 * s)))
        {
            using (LinearGradientBrush b = new LinearGradientBrush(new Rectangle(0, -1, Math.Max(2, Width), Math.Max(2, Height + 2)), top, bottom, LinearGradientMode.Vertical))
            {
                g.FillPath(b, path);
            }
            if (Enabled && Primary && !down)
            {
                using (Pen hi = new Pen(Color.FromArgb(95, 255, 255, 255)))
                {
                    g.DrawLine(hi, 4 * s, 2 * s, Width - 5 * s, 2 * s);
                }
            }
            using (Pen p = new Pen(border))
            {
                g.DrawPath(p, path);
            }
        }
        TextRenderer.DrawText(g, Text, Font, r, text, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
    }

    protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); Invalidate(); }
    protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); Invalidate(); }
    protected override void OnMouseDown(MouseEventArgs mevent) { base.OnMouseDown(mevent); Invalidate(); }
    protected override void OnMouseUp(MouseEventArgs mevent) { base.OnMouseUp(mevent); Invalidate(); }
    protected override void OnEnabledChanged(EventArgs e) { base.OnEnabledChanged(e); Invalidate(); }
}

class HeaderPanel : Panel
{
    public HeaderPanel()
    {
        SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        Graphics g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        float s = g.DpiX / 96f;
        int w = this.Width;
        int h = this.Height;

        using (LinearGradientBrush hb = new LinearGradientBrush(new Rectangle(0, 0, w, h), Color.FromArgb(52, 60, 68), Color.FromArgb(31, 37, 42), LinearGradientMode.Vertical))
        {
            g.FillRectangle(hb, 0, 0, w, h);
        }
        using (Pen hi = new Pen(Color.FromArgb(40, 255, 255, 255)))
        {
            g.DrawLine(hi, 0, 1 * s, w, 1 * s);
        }
        g.DrawLine(new Pen(Color.FromArgb(18, 22, 26)), 0, h - 1 * s, w, h - 1 * s);

        // Tilted red ClassicStrap tile with the white R
        GraphicsState state = g.Save();
        g.TranslateTransform(45f * s, 40f * s);
        g.RotateTransform(-7f);
        int tileSide = (int)Math.Round(42 * s);
        Rectangle tile = new Rectangle(-tileSide / 2, -tileSide / 2, tileSide, tileSide);
        using (LinearGradientBrush rb = new LinearGradientBrush(tile, Color.FromArgb(245, 78, 67), Color.FromArgb(186, 28, 18), LinearGradientMode.Vertical))
        {
            g.FillRectangle(rb, tile);
        }
        using (Pen tb = new Pen(Color.FromArgb(140, 17, 11)))
        {
            g.DrawRectangle(tb, tile);
        }
        using (Font rf = new Font("Segoe UI", 21f, FontStyle.Bold))
        using (StringFormat sf = new StringFormat())
        {
            sf.Alignment = StringAlignment.Center;
            sf.LineAlignment = StringAlignment.Center;
            g.DrawString("R", rf, Brushes.White, new RectangleF(-tileSide / 2f, -tileSide / 2f - 1 * s, tileSide, tileSide), sf);
        }
        g.Restore(state);

        using (Font tf = new Font("Segoe UI", 17f, FontStyle.Bold))
        {
            g.DrawString("CLASSICSTRAP", tf, Brushes.White, 82 * s, 14 * s);
        }
        using (Font sf = new Font("Segoe UI", 9f, FontStyle.Regular))
        {
            g.DrawString("Установка классического лаунчера Roblox", sf, new SolidBrush(Color.FromArgb(182, 194, 204)), 84 * s, 45 * s);
        }
        using (Font vf = new Font("Segoe UI", 8.5f, FontStyle.Bold))
        {
            StringFormat right = new StringFormat();
            right.Alignment = StringAlignment.Far;
            g.DrawString("v" + SetupProgram.Version, vf, new SolidBrush(Color.FromArgb(154, 167, 178)), new RectangleF(w - 104 * s, 20 * s, 84 * s, 20 * s), right);
        }
    }
}

class FooterPanel : Panel
{
    public FooterPanel()
    {
        SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        using (SolidBrush b = new SolidBrush(Color.FromArgb(224, 230, 235)))
        {
            e.Graphics.FillRectangle(b, 0, 0, Width, Height);
        }
        using (Pen p = new Pen(Color.FromArgb(198, 208, 216)))
        {
            float s = e.Graphics.DpiX / 96f;
            e.Graphics.DrawLine(p, 0, 1 * s, Width, 1 * s);
        }
    }
}

class ProgressPanel : Panel
{
    private int _value = 0;
    public int Value
    {
        get { return _value; }
        set { _value = Math.Max(0, Math.Min(100, value)); Invalidate(); }
    }

    public ProgressPanel()
    {
        SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
        BackColor = Color.FromArgb(233, 238, 242);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        Graphics g = e.Graphics;
        float s = g.DpiX / 96f;
        Rectangle track = new Rectangle(0, 0, Width - 1, Height - 1);
        using (LinearGradientBrush tb = new LinearGradientBrush(track, Color.FromArgb(203, 211, 218), Color.FromArgb(238, 242, 245), LinearGradientMode.Vertical))
        {
            g.FillRectangle(tb, track);
        }
        using (Pen bp = new Pen(Color.FromArgb(154, 165, 175)))
        {
            g.DrawRectangle(bp, track);
        }
        int pad = (int)Math.Round(2 * s);
        int innerW = (int)((Width - 2 * pad) * _value / 100.0);
        if (innerW > 0)
        {
            Rectangle fill = new Rectangle(pad, pad, Math.Max(1, innerW), Height - 2 * pad);
            using (LinearGradientBrush fb = new LinearGradientBrush(new Rectangle(0, 0, Math.Max(2, Width - 2 * pad), Math.Max(2, Height - 2 * pad)), Color.FromArgb(58, 205, 134), Color.FromArgb(0, 154, 82), LinearGradientMode.Vertical))
            {
                g.FillRectangle(fb, fill);
            }
            using (Pen hi = new Pen(Color.FromArgb(120, 255, 255, 255)))
            {
                g.DrawLine(hi, 3 * s, 3 * s, innerW + pad / 2, 3 * s);
            }
            using (Pen fp = new Pen(Color.FromArgb(0, 124, 65)))
            {
                g.DrawRectangle(fp, fill);
            }
        }
    }
}

class SetupForm : Form
{
    private readonly SetupOptions baseOptions;
    private readonly HeaderPanel header;
    private readonly FooterPanel footer;
    private readonly Panel pageWelcome;
    private readonly Panel pageProgress;
    private readonly Panel pageFinish;

    private TextBox txtDir;
    private CheckBox chkDesktop;
    private CheckBox chkStartMenu;
    private CheckBox chkRegister;
    private ClassicButton btnInstall;
    private ClassicButton btnCancel;
    private ClassicButton btnBrowse;

    private ProgressPanel progressBar;
    private Label lblPStatus;

    private Label lblFText;
    private CheckBox chkLaunch;
    private ClassicButton btnFinish;

    private bool installing = false;
    private string installedDir;

    public SetupForm(SetupOptions opt)
    {
        baseOptions = opt;
        try { this.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); }
        catch { }

        this.Text = "Установка ClassicStrap " + SetupProgram.Version;
        this.ClientSize = new Size(660, 470);
        this.FormBorderStyle = FormBorderStyle.FixedSingle;
        this.MaximizeBox = false;
        this.StartPosition = FormStartPosition.CenterScreen;
        this.BackColor = Color.FromArgb(233, 238, 242);
        this.Font = new Font("Segoe UI", 9F);
        this.AutoScaleMode = AutoScaleMode.None;

        header = new HeaderPanel();
        header.Location = new Point(0, 0);
        header.Size = new Size(660, 80);
        this.Controls.Add(header);

        footer = new FooterPanel();
        footer.Location = new Point(0, 410);
        footer.Size = new Size(660, 60);
        this.Controls.Add(footer);

        btnInstall = new ClassicButton();
        btnInstall.Text = "Установить";
        btnInstall.Primary = true;
        btnInstall.Location = new Point(466, 12);
        btnInstall.Size = new Size(170, 36);
        btnInstall.Click += delegate { StartInstall(); };
        footer.Controls.Add(btnInstall);

        btnCancel = new ClassicButton();
        btnCancel.Text = "Отмена";
        btnCancel.Primary = false;
        btnCancel.Location = new Point(344, 12);
        btnCancel.Size = new Size(110, 36);
        btnCancel.Click += delegate { this.Close(); };
        footer.Controls.Add(btnCancel);

        btnFinish = new ClassicButton();
        btnFinish.Text = "Завершить";
        btnFinish.Primary = true;
        btnFinish.Location = new Point(476, 12);
        btnFinish.Size = new Size(160, 36);
        btnFinish.Visible = false;
        btnFinish.Click += delegate { FinishAndClose(); };
        footer.Controls.Add(btnFinish);

        pageWelcome = BuildWelcomePage();
        pageProgress = BuildProgressPage();
        pageFinish = BuildFinishPage();
        this.Controls.Add(pageWelcome);
        this.Controls.Add(pageProgress);
        this.Controls.Add(pageFinish);

        this.AcceptButton = btnInstall;
        this.CancelButton = btnCancel;

        ShowPage(pageWelcome);
        ApplyDpiScale();
    }

    // The form is laid out in 96-DPI logical units and the app is DPI-aware, so fonts already render
    // larger on scaled displays; scale the control bounds by the same factor to keep the layout intact.
    private void ApplyDpiScale()
    {
        float s;
        using (Graphics g = this.CreateGraphics()) s = g.DpiX / 96f;
        if (s <= 1.01f) return;
        this.SuspendLayout();
        ScaleControls(this, s);
        this.ClientSize = new Size((int)Math.Round(this.ClientSize.Width * s), (int)Math.Round(this.ClientSize.Height * s));
        this.ResumeLayout(true);
    }

    private static void ScaleControls(Control parent, float s)
    {
        foreach (Control c in parent.Controls)
        {
            c.Location = new Point((int)Math.Round(c.Location.X * s), (int)Math.Round(c.Location.Y * s));
            c.Size = new Size((int)Math.Round(c.Size.Width * s), (int)Math.Round(c.Size.Height * s));
            ScaleControls(c, s);
        }
    }

    private static Label MakeLabel(string text, float size, FontStyle style, Color color, int x, int y, int w, int h)
    {
        Label l = new Label();
        l.Text = text;
        l.Font = new Font("Segoe UI", size, style);
        l.ForeColor = color;
        l.BackColor = Color.Transparent;
        l.Location = new Point(x, y);
        l.Size = new Size(w, h);
        l.UseMnemonic = false;
        return l;
    }

    private Panel BuildWelcomePage()
    {
        Panel p = new Panel();
        p.Location = new Point(0, 80);
        p.Size = new Size(660, 330);
        p.BackColor = Color.FromArgb(233, 238, 242);

        p.Controls.Add(MakeLabel("Установка ClassicStrap", 15f, FontStyle.Bold, Color.FromArgb(27, 78, 138), 26, 18, 600, 30));
        p.Controls.Add(MakeLabel(
            "Классический лаунчер и моды для Roblox. Всё уже внутри установщика: лаунчер, локальный движок, шрифты и встроенный Node.js — дополнительно ничего ставить не нужно.",
            9f, FontStyle.Regular, Color.FromArgb(78, 93, 107), 28, 54, 606, 40));
        p.Controls.Add(MakeLabel("Папка установки:", 9f, FontStyle.Regular, Color.FromArgb(43, 57, 69), 28, 101, 300, 20));

        txtDir = new TextBox();
        txtDir.Font = new Font("Segoe UI", 9.5f);
        txtDir.Location = new Point(28, 124);
        txtDir.Size = new Size(500, 25);
        txtDir.Text = baseOptions.EffectiveDir;
        p.Controls.Add(txtDir);

        btnBrowse = new ClassicButton();
        btnBrowse.Text = "Обзор...";
        btnBrowse.Primary = false;
        btnBrowse.Font = new Font("Segoe UI", 8.5f, FontStyle.Bold);
        btnBrowse.Location = new Point(538, 123);
        btnBrowse.Size = new Size(94, 27);
        btnBrowse.Click += delegate
        {
            using (FolderBrowserDialog dlg = new FolderBrowserDialog())
            {
                dlg.Description = "Куда установить ClassicStrap";
                dlg.ShowNewFolderButton = true;
                string cur = txtDir.Text.Trim();
                if (cur.Length > 0 && Directory.Exists(cur)) dlg.SelectedPath = cur;
                if (dlg.ShowDialog(this) == DialogResult.OK) txtDir.Text = dlg.SelectedPath;
            }
        };
        p.Controls.Add(btnBrowse);

        chkDesktop = new CheckBox();
        chkDesktop.Text = "Создать ярлык на рабочем столе";
        chkDesktop.Location = new Point(28, 166);
        chkDesktop.Size = new Size(600, 22);
        chkDesktop.Checked = !baseOptions.NoDesktop;
        chkDesktop.BackColor = Color.Transparent;
        p.Controls.Add(chkDesktop);

        chkStartMenu = new CheckBox();
        chkStartMenu.Text = "Создать ярлык в меню «Пуск»";
        chkStartMenu.Location = new Point(28, 190);
        chkStartMenu.Size = new Size(600, 22);
        chkStartMenu.Checked = !baseOptions.NoStartMenu;
        chkStartMenu.BackColor = Color.Transparent;
        p.Controls.Add(chkStartMenu);

        chkRegister = new CheckBox();
        chkRegister.Text = "Сделать ClassicStrap обработчиком ссылок Roblox (roblox-player:, roblox://)";
        chkRegister.Location = new Point(28, 214);
        chkRegister.Size = new Size(604, 22);
        chkRegister.Checked = !baseOptions.NoRegister;
        chkRegister.BackColor = Color.Transparent;
        p.Controls.Add(chkRegister);

        p.Controls.Add(MakeLabel(
            "Установка идёт для текущего пользователя и не требует прав администратора. Занимает около 120 МБ на диске. Прежний обработчик ссылок Roblox сохраняется в бэкапе — его можно вернуть в ClassicStrap → Система.",
            8.25f, FontStyle.Regular, Color.FromArgb(107, 120, 133), 28, 250, 604, 48));

        return p;
    }

    private Panel BuildProgressPage()
    {
        Panel p = new Panel();
        p.Location = new Point(0, 80);
        p.Size = new Size(660, 330);
        p.BackColor = Color.FromArgb(233, 238, 242);

        p.Controls.Add(MakeLabel("Установка ClassicStrap…", 15f, FontStyle.Bold, Color.FromArgb(27, 78, 138), 26, 22, 600, 30));
        p.Controls.Add(MakeLabel(
            "Распаковываем файлы и настраиваем ярлыки. Не закрывай окно установщика.",
            9f, FontStyle.Regular, Color.FromArgb(78, 93, 107), 28, 60, 604, 36));

        lblPStatus = MakeLabel("Подготовка…", 9.5f, FontStyle.Bold, Color.FromArgb(43, 57, 69), 28, 116, 604, 22);
        lblPStatus.AutoEllipsis = true;
        p.Controls.Add(lblPStatus);

        progressBar = new ProgressPanel();
        progressBar.Location = new Point(28, 146);
        progressBar.Size = new Size(604, 22);
        p.Controls.Add(progressBar);

        p.Controls.Add(MakeLabel(
            "Обычно установка занимает 5–20 секунд.",
            8.25f, FontStyle.Regular, Color.FromArgb(107, 120, 133), 28, 180, 604, 20));

        return p;
    }

    private Panel BuildFinishPage()
    {
        Panel p = new Panel();
        p.Location = new Point(0, 80);
        p.Size = new Size(660, 330);
        p.BackColor = Color.FromArgb(233, 238, 242);

        p.Controls.Add(MakeLabel("ClassicStrap установлен!", 15f, FontStyle.Bold, Color.FromArgb(29, 123, 76), 26, 22, 600, 30));

        lblFText = MakeLabel("", 9.5f, FontStyle.Regular, Color.FromArgb(52, 66, 79), 28, 62, 604, 84);
        p.Controls.Add(lblFText);

        chkLaunch = new CheckBox();
        chkLaunch.Text = "Запустить ClassicStrap сейчас";
        chkLaunch.Location = new Point(28, 160);
        chkLaunch.Size = new Size(400, 24);
        chkLaunch.Checked = true;
        chkLaunch.BackColor = Color.Transparent;
        p.Controls.Add(chkLaunch);

        return p;
    }

    private void ShowPage(Panel page)
    {
        pageWelcome.Visible = (page == pageWelcome);
        pageProgress.Visible = (page == pageProgress);
        pageFinish.Visible = (page == pageFinish);

        btnInstall.Visible = (page == pageWelcome);
        btnCancel.Visible = (page == pageWelcome);
        btnFinish.Visible = (page == pageFinish);

        this.AcceptButton = (page == pageFinish) ? (IButtonControl)btnFinish : btnInstall;
        this.CancelButton = (page == pageWelcome) ? (IButtonControl)btnCancel : null;
    }

    private void SafeUi(MethodInvoker action)
    {
        if (this.IsDisposed) return;
        try
        {
            if (this.IsHandleCreated) this.BeginInvoke(action);
        }
        catch { }
    }

    private SetupOptions CollectOptions()
    {
        SetupOptions opt = new SetupOptions();
        try
        {
            opt.Dir = SetupOptions.NormalizeDir(txtDir.Text);
        }
        catch
        {
            opt.Dir = null;
        }
        opt.NoDesktop = !chkDesktop.Checked;
        opt.NoStartMenu = !chkStartMenu.Checked;
        opt.NoRegister = !chkRegister.Checked;
        opt.NoLaunch = baseOptions.NoLaunch;
        return opt;
    }

    private void StartInstall()
    {
        if (installing) return;
        SetupOptions opt = CollectOptions();
        if (string.IsNullOrEmpty(opt.Dir))
        {
            MessageBox.Show(this, "Укажи корректную папку для установки.", "ClassicStrap", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        string root = Path.GetPathRoot(opt.Dir);
        if (!string.IsNullOrEmpty(root) && string.Equals(opt.Dir.TrimEnd('\\'), root.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
        {
            MessageBox.Show(this, "Нельзя установить ClassicStrap в корень диска. Выбери папку, например:\n" + SetupOptions.DefaultDir, "ClassicStrap", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }

        installing = true;
        installedDir = opt.Dir;
        progressBar.Value = 0;
        lblPStatus.Text = "Подготовка…";
        ShowPage(pageProgress);

        Thread worker = new Thread(delegate()
        {
            try
            {
                InstallerCore.Install(opt, delegate(int pct, string status)
                {
                    SafeUi(delegate
                    {
                        progressBar.Value = pct;
                        lblPStatus.Text = status;
                    });
                });
                SafeUi(delegate
                {
                    installing = false;
                    ShowFinish(opt);
                });
            }
            catch (Exception ex)
            {
                InstallerCore.Log("ERROR: " + ex);
                SafeUi(delegate
                {
                    installing = false;
                    ShowPage(pageWelcome);
                    MessageBox.Show(this, "Не удалось установить ClassicStrap:\n\n" + ex.Message, "ClassicStrap", MessageBoxButtons.OK, MessageBoxIcon.Error);
                });
            }
        });
        worker.IsBackground = true;
        worker.Start();
    }

    private void ShowFinish(SetupOptions opt)
    {
        string dir = string.IsNullOrEmpty(installedDir) ? opt.EffectiveDir : installedDir;
        StringBuilder sb = new StringBuilder();
        sb.Append("Установлено в:\r\n").Append(dir).Append("\r\n\r\n");
        if (!opt.NoDesktop || !opt.NoStartMenu)
            sb.Append("Ярлыки созданы").Append(!opt.NoRegister ? ", ClassicStrap назначен обработчиком ссылок Roblox." : ".");
        else if (!opt.NoRegister)
            sb.Append("ClassicStrap назначен обработчиком ссылок Roblox.");
        else
            sb.Append("Запустить лаунчер можно из папки установки.");

        lblFText.Text = sb.ToString();
        chkLaunch.Checked = !opt.NoLaunch;
        chkLaunch.Visible = !opt.NoLaunch;
        ShowPage(pageFinish);
    }

    private void FinishAndClose()
    {
        if (chkLaunch.Visible && chkLaunch.Checked)
        {
            try
            {
                string dir = string.IsNullOrEmpty(installedDir) ? baseOptions.EffectiveDir : installedDir;
                string exe = Path.Combine(dir, "ClassicStrap.exe");
                ProcessStartInfo psi = new ProcessStartInfo(exe);
                psi.UseShellExecute = true;
                psi.WorkingDirectory = dir;
                Process.Start(psi);
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "Не удалось запустить ClassicStrap:\n" + ex.Message, "ClassicStrap", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }
        this.Close();
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (installing)
        {
            e.Cancel = true;
            return;
        }
        base.OnFormClosing(e);
    }
}
