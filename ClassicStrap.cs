using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class ClassicStrapProgram
{
    private const int Port = 38475;
    private const string BaseUrl = "http://127.0.0.1:" + "38475";

    [STAThread]
    private static int Main(string[] args)
    {
        string projectDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        bool dryRun = false;
        bool ui = args.Length == 0;
        string playerUri = null;
        bool skipApply = false;
        bool registerFlag = false;
        bool unregisterFlag = false;

        for (int i = 0; i < args.Length; i++)
        {
            string a = args[i];
            if (a == "--dry-run" || a == "-dry-run")
            {
                dryRun = true;
            }
            else if (a == "--ui" || a == "-ui")
            {
                ui = true;
            }
            else if (a == "--register")
            {
                registerFlag = true;
            }
            else if (a == "--skip-apply" || a == "-skipapply")
            {
                skipApply = true;
            }
            else if (a == "--unregister")
            {
                unregisterFlag = true;
            }
            else if ((a == "-player" || a == "--player") && i + 1 < args.Length)
            {
                playerUri = args[i + 1];
                i++;
            }
            else if (a.StartsWith("roblox-player:", StringComparison.OrdinalIgnoreCase) ||
                     a.StartsWith("roblox:", StringComparison.OrdinalIgnoreCase))
            {
                playerUri = a;
            }
        }

        if (registerFlag)
        {
            return CallHandlerApi("/api/handler/register", projectDir, dryRun);
        }
        if (unregisterFlag)
        {
            return CallHandlerApi("/api/handler/unregister", projectDir, dryRun);
        }
        if (!string.IsNullOrEmpty(playerUri))
        {
            if (dryRun)
            {
                return 0;
            }
            return HandlePlayerLaunch(projectDir, playerUri, skipApply);
        }
        if (ui || args.Length == 0)
        {
            if (dryRun) return 0;
            return LaunchUi(projectDir);
        }
        return LaunchUi(projectDir);
    }

    private static string HttpGet(string url, int timeoutMs)
    {
        HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
        req.Method = "GET";
        req.Proxy = null;
        req.Timeout = timeoutMs;
        req.ReadWriteTimeout = timeoutMs;
        using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
        using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
        {
            return sr.ReadToEnd();
        }
    }

    private static string HttpPostJson(string url, string json, int timeoutMs)
    {
        HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
        req.Method = "POST";
        req.ContentType = "application/json; charset=utf-8";
        req.Proxy = null;
        req.Timeout = timeoutMs;
        req.ReadWriteTimeout = timeoutMs;
        byte[] bytes = Encoding.UTF8.GetBytes(json);
        req.ContentLength = bytes.Length;
        using (Stream s = req.GetRequestStream())
        {
            s.Write(bytes, 0, bytes.Length);
        }
        try
        {
            using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
            using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
            {
                return sr.ReadToEnd();
            }
        }
        catch (WebException ex)
        {
            if (ex.Response != null)
            {
                using (StreamReader sr = new StreamReader(ex.Response.GetResponseStream(), Encoding.UTF8))
                {
                    string body = sr.ReadToEnd();
                    if (!string.IsNullOrEmpty(body))
                    {
                        int idx = body.IndexOf("\"error\":");
                        if (idx >= 0)
                        {
                            string tail = body.Substring(idx + 8).TrimStart();
                            if (tail.StartsWith("\""))
                            {
                                int end = tail.IndexOf('"', 1);
                                if (end > 1)
                                {
                                    return "{\"ok\":false,\"error\":" + tail.Substring(0, end + 1) + "}";
                                }
                            }
                        }
                    }
                }
            }
            throw;
        }
    }

    private static bool IsBackendUp()
    {
        try
        {
            string s = HttpGet(BaseUrl + "/api/ping", 1500);
            return s != null && s.IndexOf("\"ok\":true", StringComparison.Ordinal) >= 0;
        }
        catch
        {
            return false;
        }
    }

    private static void EnsureBackend(string projectDir)
    {
        if (IsBackendUp()) return;
        string bundledNode = Path.Combine(projectDir, "node.exe");
        ProcessStartInfo psi = new ProcessStartInfo();
        // Installed builds ship their own node.exe; portable/dev copies fall back to Node.js from PATH.
        psi.FileName = File.Exists(bundledNode) ? bundledNode : "node";
        psi.Arguments = "server.js";
        psi.WorkingDirectory = projectDir;
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.WindowStyle = ProcessWindowStyle.Hidden;
        try
        {
            Process.Start(psi);
        }
        catch (Exception ex)
        {
            throw new Exception("Не удалось запустить локальный движок ClassicStrap: рядом с ClassicStrap.exe нет встроенного node.exe, а Node.js не установлен в системе.", ex);
        }
        for (int i = 0; i < 225; i++)
        {
            Thread.Sleep(200);
            if (IsBackendUp()) return;
        }
        throw new Exception("Локальный движок ClassicStrap не ответил за 45 секунд. Перезапусти ClassicStrap.");
    }

    private static string JsonEscape(string s)
    {
        StringBuilder sb = new StringBuilder();
        foreach (char c in s)
        {
            if (c == '\\') sb.Append("\\\\");
            else if (c == '"') sb.Append("\\\"");
            else if (c == '\n') sb.Append("\\n");
            else if (c == '\r') sb.Append("\\r");
            else if (c == '\t') sb.Append("\\t");
            else if (c < ' ') sb.Append("\\u" + ((int)c).ToString("x4"));
            else sb.Append(c);
        }
        return "\"" + sb.ToString() + "\"";
    }

    private static string ExtractError(string json)
    {
        if (string.IsNullOrEmpty(json)) return "";
        int idx = json.IndexOf("\"error\":");
        if (idx < 0) return "";
        string tail = json.Substring(idx + 8).TrimStart();
        if (!tail.StartsWith("\"")) return "";
        int end = tail.IndexOf('"', 1);
        if (end <= 1) return "";
        return tail.Substring(1, end - 1);
    }

    private static int CallHandlerApi(string path, string projectDir, bool dryRun)
    {
        if (dryRun) return 0;
        try
        {
            EnsureBackend(projectDir);
            string resp = HttpPostJson(BaseUrl + path, "{}", 30000);
            return resp != null && resp.IndexOf("\"ok\":true", StringComparison.Ordinal) >= 0 ? 0 : 1;
        }
        catch
        {
            return 1;
        }
    }

    private static int HandlePlayerLaunch(string projectDir, string uri, bool skipApply)
    {
        string error = null;
        SplashForm form = new SplashForm();
        form.Shown += delegate
        {
            Thread worker = new Thread(delegate()
            {
                try
                {
                    EnsureBackend(projectDir);
                    form.SetStatus(skipApply ? "Передаём запуск в Roblox Player..." : "Применяем классическое небо, курсор и Fast Flags...");
                    string json = "{\"uri\":" + JsonEscape(uri) + (skipApply ? ",\"skipApply\":true" : "") + "}";
                    string resp = HttpPostJson(BaseUrl + "/api/launch", json, 180000);
                    if (resp == null || resp.IndexOf("\"ok\":true", StringComparison.Ordinal) < 0)
                    {
                        string msg = ExtractError(resp);
                        throw new Exception(string.IsNullOrEmpty(msg) ? "Не удалось запустить Roblox Player." : msg);
                    }
                    form.SetStatus("Roblox Player запускается...");
                    Thread.Sleep(450);
                }
                catch (Exception ex)
                {
                    error = ex.Message;
                }
                finally
                {
                    try
                    {
                        form.BeginInvoke((MethodInvoker)delegate { form.Close(); });
                    }
                    catch { }
                }
            });
            worker.IsBackground = true;
            worker.Start();
        };
        Application.Run(form);
        if (error != null)
        {
            MessageBox.Show(error, "ClassicStrap", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
        return 0;
    }

    private static int LaunchUi(string projectDir)
    {
        try
        {
            EnsureBackend(projectDir);
            string edgeX86 = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe");
            string edgeX64 = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\Edge\Application\msedge.exe");
            string chrome = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Google\Chrome\Application\chrome.exe");
            string browser = null;
            if (File.Exists(edgeX86)) browser = edgeX86;
            else if (File.Exists(edgeX64)) browser = edgeX64;
            else if (File.Exists(chrome)) browser = chrome;

            if (browser != null)
            {
                ProcessStartInfo psi = new ProcessStartInfo(browser, "--app=" + BaseUrl + " --window-size=1240,790");
                psi.UseShellExecute = false;
                Process.Start(psi);
            }
            else
            {
                ProcessStartInfo psi = new ProcessStartInfo(BaseUrl);
                psi.UseShellExecute = true;
                Process.Start(psi);
            }
            return 0;
        }
        catch (Exception ex)
        {
            MessageBox.Show("Не удалось открыть ClassicStrap:\n" + ex.Message, "ClassicStrap", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}

class SplashForm : Form
{
    private Label statusLabel;
    private Label detailLabel;
    private Panel bar;
    private System.Windows.Forms.Timer barTimer;
    private int progress = 14;

    public SplashForm()
    {
        this.FormBorderStyle = FormBorderStyle.None;
        this.StartPosition = FormStartPosition.CenterScreen;
        this.TopMost = true;
        this.ShowInTaskbar = false;
        this.ClientSize = new Size(460, 176);
        this.BackColor = Color.FromArgb(227, 232, 236);
        this.Text = "ClassicStrap — запуск Roblox";
        this.DoubleBuffered = true;

        Label title = new Label();
        title.Text = "CLASSICSTRAP";
        title.Font = new Font("Segoe UI", 13.5f, FontStyle.Bold);
        title.ForeColor = Color.White;
        title.BackColor = Color.Transparent;
        title.AutoSize = true;
        title.Location = new Point(62, 12);
        title.TextAlign = ContentAlignment.MiddleLeft;
        this.Controls.Add(title);

        Label subtitle = new Label();
        subtitle.Text = "Классический запуск Roblox Player";
        subtitle.Font = new Font("Segoe UI", 8.5f, FontStyle.Regular);
        subtitle.ForeColor = Color.FromArgb(182, 194, 204);
        subtitle.BackColor = Color.Transparent;
        subtitle.AutoSize = true;
        subtitle.Location = new Point(64, 35);
        this.Controls.Add(subtitle);

        Label ver = new Label();
        ver.Text = "v1.0.1";
        ver.Font = new Font("Segoe UI", 8f, FontStyle.Bold);
        ver.ForeColor = Color.FromArgb(154, 167, 178);
        ver.BackColor = Color.Transparent;
        ver.AutoSize = true;
        ver.Location = new Point(414, 21);
        this.Controls.Add(ver);

        statusLabel = new Label();
        statusLabel.Text = "Подключаемся к Roblox Player...";
        statusLabel.Font = new Font("Segoe UI", 10.5f, FontStyle.Bold);
        statusLabel.ForeColor = Color.FromArgb(38, 48, 57);
        statusLabel.AutoSize = true;
        statusLabel.Location = new Point(24, 78);
        this.Controls.Add(statusLabel);

        detailLabel = new Label();
        detailLabel.Text = "Прямой запуск RobloxPlayerBeta.exe • небо, курсор и Fast Flags ClassicStrap";
        detailLabel.Font = new Font("Segoe UI", 8.5f, FontStyle.Regular);
        detailLabel.ForeColor = Color.FromArgb(104, 118, 130);
        detailLabel.AutoSize = true;
        detailLabel.Location = new Point(24, 104);
        this.Controls.Add(detailLabel);

        bar = new Panel();
        bar.Location = new Point(24, 134);
        bar.Size = new Size(412, 18);
        bar.BackColor = Color.FromArgb(227, 232, 236);
        bar.Paint += delegate(object sender, PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            Rectangle track = new Rectangle(0, 0, bar.Width - 1, bar.Height - 1);
            using (LinearGradientBrush tb = new LinearGradientBrush(track, Color.FromArgb(203, 211, 218), Color.FromArgb(238, 242, 245), LinearGradientMode.Vertical))
            {
                g.FillRectangle(tb, track);
            }
            g.DrawRectangle(new Pen(Color.FromArgb(154, 165, 175)), track);
            int innerW = Math.Max(0, (bar.Width - 4) * progress / 100);
            if (innerW > 0)
            {
                Rectangle fill = new Rectangle(2, 2, innerW, bar.Height - 4);
                using (LinearGradientBrush fb = new LinearGradientBrush(new Rectangle(0, 0, Math.Max(2, bar.Width - 4), bar.Height - 4), Color.FromArgb(58, 205, 134), Color.FromArgb(0, 154, 82), LinearGradientMode.Vertical))
                {
                    g.FillRectangle(fb, fill);
                }
                using (Pen hi = new Pen(Color.FromArgb(120, 255, 255, 255)))
                {
                    g.DrawLine(hi, 3, 3, innerW + 1, 3);
                }
                g.DrawRectangle(new Pen(Color.FromArgb(0, 124, 65)), fill);
            }
        };
        this.Controls.Add(bar);

        Label foot = new Label();
        foot.Text = "ClassicStrap • Roblox Classic";
        foot.Font = new Font("Segoe UI", 7.5f, FontStyle.Regular);
        foot.ForeColor = Color.FromArgb(132, 144, 155);
        foot.AutoSize = true;
        foot.Location = new Point(24, 157);
        this.Controls.Add(foot);

        barTimer = new System.Windows.Forms.Timer();
        barTimer.Interval = 70;
        barTimer.Tick += delegate(object sender, EventArgs e)
        {
            if (progress < 93)
            {
                progress++;
                bar.Invalidate();
            }
        };
        barTimer.Start();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        Graphics g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        int w = this.ClientSize.Width;
        int headerH = 58;

        // Classic dark Roblox top bar
        using (LinearGradientBrush hb = new LinearGradientBrush(new Rectangle(0, 0, w, headerH), Color.FromArgb(52, 60, 68), Color.FromArgb(31, 37, 42), LinearGradientMode.Vertical))
        {
            g.FillRectangle(hb, 0, 0, w, headerH);
        }
        using (Pen hi = new Pen(Color.FromArgb(40, 255, 255, 255)))
        {
            g.DrawLine(hi, 0, 1, w, 1);
        }
        g.DrawLine(new Pen(Color.FromArgb(18, 22, 26)), 0, headerH, w, headerH);

        // Tilted red ClassicStrap tile (classic Roblox 2013 style)
        GraphicsState state = g.Save();
        g.TranslateTransform(34f, 29f);
        g.RotateTransform(-7f);
        Rectangle tile = new Rectangle(-16, -16, 32, 32);
        using (LinearGradientBrush rb = new LinearGradientBrush(tile, Color.FromArgb(245, 78, 67), Color.FromArgb(186, 28, 18), LinearGradientMode.Vertical))
        {
            g.FillRectangle(rb, tile);
        }
        g.DrawRectangle(new Pen(Color.FromArgb(140, 17, 11)), tile);
        using (Font rf = new Font("Segoe UI", 15f, FontStyle.Bold))
        using (StringFormat sf = new StringFormat())
        {
            sf.Alignment = StringAlignment.Center;
            sf.LineAlignment = StringAlignment.Center;
            g.DrawString("R", rf, Brushes.White, new RectangleF(-16, -17, 32, 32), sf);
        }
        g.Restore(state);

        // Border
        g.DrawRectangle(new Pen(Color.FromArgb(128, 140, 151)), 0, 0, w - 1, this.ClientSize.Height - 1);
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        try { if (barTimer != null) { barTimer.Stop(); barTimer.Dispose(); } } catch { }
        base.OnFormClosed(e);
    }

    public void SetStatus(string text)
    {
        try
        {
            if (this.IsHandleCreated && !this.IsDisposed)
            {
                this.BeginInvoke((MethodInvoker)delegate
                {
                    if (!this.IsDisposed) statusLabel.Text = text;
                });
            }
        }
        catch { }
    }
}
